import { clip, json } from './text.js';
import { secHeaders } from './sec.js';
import { formDOf } from '../form-d.js';

const ARCHIVES = 'https://www.sec.gov/Archives/';
const API = 'https://efts.sec.gov/LATEST/search-index';
/** The search answers 100 hits a page; a read takes at most this many pages (the SEC allows 10 requests a second). */
const PAGE = 100;
const MAX_PAGES = 40;
/** A window the search counts above this many hits is read one day at a time: the search serves 10 000 hits of a query, and a read stops at MAX_PAGES. */
const WINDOW_HITS = PAGE * MAX_PAGES;
const DAY_MS = 86400000;
/** The forms this reader takes: offerings and registrations of capital. */
const FORMS = ['D', 'D/A', 'S-1', 'S-1/A', 'F-1', 'F-1/A', 'S-11', 'C', 'C/A', '1-A', '1-A/A'];

const formSlug = form => form.toLowerCase().replace(/\//g, '-').replace(/[^a-z0-9-]+/g, '-');
const dayOf = ms => new Date(ms).toISOString().slice(0, 10);

function window({ start }, since) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start ?? '')) throw new Error('edgar-search: start is a day (YYYY-MM-DD)');
    const from = Math.max(Date.parse(start), since ? Date.parse(since) - 2 * DAY_MS : 0);
    // The end is 30 days after the start: a filter the search needs, not the clock.
    return { from: dayOf(from), to: dayOf(from + 30 * DAY_MS) };
}
const pageUrl = ({ forms }, { from, to }, offset) =>
    `${API}?forms=${encodeURIComponent(forms.join(','))}&dateRange=custom&startdt=${from}&enddt=${to}${offset ? `&from=${offset}` : ''}`;

/** A filing's file in the archive, not a page of the search. */
const isDocument = r => r.url.startsWith(ARCHIVES);

/** Form D and its amendment: the forms whose primary_doc.xml holds amounts. */
const AMOUNT_FORMS = new Set(['D', 'D/A']);

/** The filings the search pages name, one for each accession number: the record without its amounts, and the URL of its primary_doc.xml. */
function filingsOf(searches) {
    const byAccession = new Map();
    for (const response of searches) {
        const body = json(response);
        if (!Array.isArray(body?.hits?.hits)) throw new Error('edgar-search: not a search answer');
        for (const hit of body.hits.hits) {
            const s = hit._source ?? {};
            const accession = s.adsh, form = s.form ?? s.file_type, filed = s.file_date;
            if (!accession || !form || !/^\d{4}-\d{2}-\d{2}$/.test(filed ?? '') || byAccession.has(accession)) continue;
            const cik = String(s.ciks?.[0] ?? '').padStart(10, '0');
            if (!/^\d{10}$/.test(cik)) continue;
            const name = String(s.display_names?.[0] ?? '').replace(/\s*\(CIK \d+\)\s*$/, '').replace(/\s+/g, ' ').trim() || null;
            const document = String(hit._id ?? '').split(':')[1] ?? null;
            const folder = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, '')}`;
            byAccession.set(accession, {
                key: accession,
                class: `edgar.filing.${formSlug(form)}`,
                at: filed,
                title: clip(`${form}: ${name ?? cik}${s.biz_locations?.[0] ? ` (${s.biz_locations[0]})` : ''}, filed ${filed}`, 300),
                about: `cik:${cik}`,
                amountsUrl: `${folder}/primary_doc.xml`,
                data: {
                    accession,
                    form,
                    cik,
                    company: name,
                    filed,
                    businessLocation: s.biz_locations?.[0] ?? null,
                    businessState: s.biz_states?.[0] ?? null,
                    incorporated: s.inc_states?.[0] ?? null,
                    fileNumber: s.file_num?.[0] ?? null,
                    items: (s.items ?? []).map(String),
                    filers: (s.ciks ?? []).length,
                    url: document ? `${folder}/${document}` : `${folder}/`,
                },
            });
        }
    }
    return byAccession;
}

/**
 * SEC EDGAR full-text search (docs/sources.md § edgar-search): the filings of some forms that every filer made in a
 * window of days, keyless JSON with the SEC's declared user agent. It is the market-wide reader of capital being raised:
 * Form D (exempt offerings: new funds, venture rounds, private placements), S-1 and F-1 (IPO registrations), Form C
 * (crowdfunding) and 1-A (Regulation A). The window starts at `start`, or two days before `since`, and is 30 days long.
 * 100 hits a page: one request, then one `more` round for the pages the count names (at most 40). A window the search
 * counts above 4 000 hits is read one day at a time, every page of each day (two more rounds), so no day is cut.
 *
 * Class `edgar.filing.<form>` (`edgar.filing.d`, `edgar.filing.s-1-a`). Key: the accession number (one filing is one
 * record, however many of its documents the index holds).
 *
 * A Form D (and D/A) record also carries its money (the last `more` round, one request a filing at the SEC's rate): the
 * fields of its primary_doc.xml, read by the XML's grammar (../form-d.js): `offeringAmount`, `amountSold`, `amountRemaining`,
 * `investors`, `industryGroup`, `minimumInvestment`, `firstSale` and more, with `amountsUrl` (the file read) and
 * `amountsStatus` (`read`, `unavailable` when the SEC did not serve the file, `unreadable` when it is not a Form D).
 * A read of a busy window (one day at a time) uses all three `more` rounds: the days' first pages, their other pages,
 * the amounts.
 */
export default {
    id: 'edgar-search',
    describe: 'SEC EDGAR full-text search: every filing of some forms (D, S-1, F-1, C, 1-A) in a window of days; keyless with a declared user agent',
    classes: ['edgar.filing.*'],
    terms: 'sec',
    needs: ['sec.USER_AGENT'],
    optional: [],
    minEvery: '6h',
    rate: { by: 'sec', limits: [{ per: '1s', max: 10 }] },
    params: { forms: 'string[]', start: 'string' },
    requests(params, { secrets, since } = {}) {
        for (const f of params.forms ?? []) if (!FORMS.includes(f)) throw new Error(`edgar-search: a form is one of ${FORMS.join(', ')}`);
        return [{ url: pageUrl(params, window(params, since), 0), headers: secHeaders(secrets) }];
    },
    more(params, responses, { secrets, since } = {}) {
        const w = window(params, since), headers = secHeaders(secrets);
        const total = r => Number(json(r)?.hits?.total?.value ?? 0);
        const pagesOf = (range, n, from = 1) => Array.from({ length: Math.max(Math.min(Math.ceil(n / PAGE), MAX_PAGES) - from, 0) }, (_, i) => ({ url: pageUrl(params, range, (from + i) * PAGE), headers }));
        let listing;
        if (total(responses[0]) <= WINDOW_HITS) listing = pagesOf(w, total(responses[0]));
        else {
            // A busy window: every day of it is read, its first page, then every page that day's count names. Without this a
            // long window (a read with no `since`) stops at its 4 000th hit and the later days are never read.
            listing = [];
            for (let ms = Date.parse(w.from); ms <= Date.parse(w.to); ms += DAY_MS) {
                const day = { from: dayOf(ms), to: dayOf(ms) }, first = pageUrl(params, day, 0);
                listing.push({ url: first, headers });
                const answered = responses.find(r => r.url === first);
                if (answered) listing.push(...pagesOf(day, total(answered)));
            }
        }
        const fetched = new Set(responses.map(r => r.url));
        return listing.filter(r => !fetched.has(r.url));
    },
    /**
     * A Form D's money is the second read of its record (the ingest's `detail`, docs/capital.md § Form D's money), made only
     * for a filing whose key the run does not hold yet, at most `perRead` a read, each one a slot of the SEC key's bucket.
     * A file the SEC does not serve is that filing's answer (`unavailable`), not the read's; a filing over the bound is
     * appended `unavailable` too (`unread`), and a publish step asks for its file again (`retryAmounts`). Until
     * 2026-11-11 every filing of the window was asked for inside the listing's read: about 2 000 files held at once, and
     * production's read died with no trace.
     */
    detail: {
        fields: ['offeringAmount', 'offeringIndefinite', 'amountSold', 'amountRemaining', 'investors', 'minimumInvestment', 'firstSale', 'industryGroup', 'fundType', 'currency', 'amountsStatus'],
        rate: { per: '1s', max: 10 },
        perRead: 300,
        readAt: 'amountsReadAt',
        wants: data => AMOUNT_FORMS.has(data.form) && data.amountsStatus === undefined && typeof data.amountsUrl === 'string',
        requests: (data, secrets) => [{ url: data.amountsUrl, headers: { ...secHeaders(secrets), accept: 'application/xml' }, optional: true }],
        parse(_data, responses) {
            const r = responses[0];
            const xml = r && r.status >= 200 && r.status <= 299 && r.text ? r.text : undefined;
            const amounts = xml === undefined ? null : formDOf(xml);
            return { ...(amounts ? { ...amounts, currency: 'USD' } : {}), amountsStatus: xml === undefined ? 'unavailable' : amounts ? 'read' : 'unreadable' };
        },
        unread: () => ({ amountsStatus: 'unavailable' }),
    },
    parse(_params, responses) {
        // A Form D names its primary_doc.xml; its amounts are the second read (`detail`).
        return [...filingsOf(responses.filter(r => !isDocument(r))).values()].map(({ amountsUrl, ...record }) =>
            AMOUNT_FORMS.has(record.data.form) ? { ...record, data: { ...record.data, amountsUrl } } : record);
    },
};
