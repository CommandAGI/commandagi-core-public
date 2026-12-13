import { clip, json } from './text.js';

const API = 'https://api.nsf.gov/services/v1/awards.json';
const RPP = 25;
const MAX_PAGES = 40;
const DAY_MS = 86400000;
const FIELDS = ['id', 'title', 'agency', 'awardeeName', 'awardeeStateCode', 'awardeeCountryCode', 'ueiNumber', 'fundsObligatedAmt', 'estimatedTotalAmt',
    'date', 'startDate', 'expDate', 'fundProgramName', 'transType', 'cfdaNumber', 'dirAbbr', 'divAbbr'];

/** NSF writes days as MM/DD/YYYY. */
const day = text => {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(text ?? '').trim());
    return m ? `${m[3]}-${m[1]}-${m[2]}` : null;
};
const mdy = ms => { const d = new Date(ms).toISOString(); return `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`; };
const amount = v => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

function url({ start, program }, since, offset) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start ?? '')) throw new Error('nsf-awards: start is a day (YYYY-MM-DD)');
    const from = Math.max(Date.parse(start), since ? Date.parse(since) - 7 * DAY_MS : 0);
    const q = new URLSearchParams({ dateStart: mdy(from), printFields: FIELDS.join(','), rpp: String(RPP), offset: String(offset) });
    if (program) q.set('fundProgramName', program);
    return `${API}?${q}`;
}

/**
 * NSF's Award Search API (docs/sources.md § nsf-awards), keyless JSON: the awards NSF made from `start`, or a week before
 * `since`, by award date, narrowed by the funding program's name (`program`, the API's
 * `fundProgramName`, which matches a part of it: "SBIR" takes SBIR Phase I and II). 25 a page (the API's most), at
 * most 40 pages. The API answers the investigators' names and emails too: this reader keeps none of them.
 *
 * Class `nsf.award`. Key `<award id>:<award date>:<obligated amount>`: an amendment that adds money is a new record.
 */
export default {
    id: 'nsf-awards',
    describe: 'NSF Award Search API: awards by award date and funding program (SBIR, STTR …); keyless',
    classes: ['nsf.award'],
    terms: 'nsf',
    needs: [],
    optional: [],
    minEvery: '1d',
    rate: { by: 'nsf', limits: [{ per: '1m', max: 30 }] },
    params: { start: 'string', program: 'string?' },
    requests(params, { since } = {}) {
        return [{ url: url(params, since, 1), headers: { accept: 'application/json' } }];
    },
    more(params, responses, { since } = {}) {
        const total = Number(json(responses[0])?.response?.metadata?.totalCount ?? 0);
        const pages = Math.min(Math.ceil(total / RPP), MAX_PAGES);
        return Array.from({ length: Math.max(pages - 1, 0) }, (_, i) => ({ url: url(params, since, (i + 1) * RPP + 1), headers: { accept: 'application/json' } }));
    },
    parse(_params, responses) {
        const records = [], seen = new Set();
        for (const response of responses) {
            const body = json(response);
            const awards = body?.response?.award;
            if (!Array.isArray(awards)) throw new Error(`nsf-awards: ${body?.response?.serviceNotification?.[0]?.notificationMessage ?? 'not an awards answer'}`);
            for (const a of awards) {
                const id = a.id ? String(a.id) : null, date = day(a.date), obligated = amount(a.fundsObligatedAmt);
                if (!id || !date) continue;
                const key = `${id}:${date}:${obligated ?? ''}`;
                if (seen.has(key)) continue;
                seen.add(key);
                records.push({
                    key,
                    class: 'nsf.award',
                    at: date,
                    title: clip(`NSF ${id}: ${a.awardeeName ?? '?'}${obligated != null ? `, $${obligated.toLocaleString('en-US')}` : ''} (${a.fundProgramName ?? 'NSF'}): ${a.title ?? ''}`, 300),
                    about: `nsf:${id}`,
                    data: {
                        award: id,
                        title: a.title ? clip(a.title, 300) : null,
                        awardee: a.awardeeName ?? null,
                        state: a.awardeeStateCode ?? null,
                        country: a.awardeeCountryCode ?? null,
                        uei: a.ueiNumber || null,
                        obligated,
                        estimatedTotal: amount(a.estimatedTotalAmt),
                        currency: 'USD',
                        awarded: date,
                        start: day(a.startDate),
                        end: day(a.expDate),
                        program: a.fundProgramName ?? null,
                        instrument: a.transType ?? null,
                        cfda: a.cfdaNumber ?? null,
                        directorate: a.dirAbbr ?? null,
                        url: `https://www.nsf.gov/awardsearch/showAward?AWD_ID=${id}`,
                    },
                });
            }
        }
        return records;
    },
};
