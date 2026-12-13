import { clip, fnv32, json, keyedRequest, num, secret } from './text.js';

const API = 'https://api.sam.gov/opportunities/v2/search';
/** The procurement types the API takes (`ptype`); it refuses f and l. */
const PTYPES = ['u', 'p', 'a', 'r', 's', 'o', 'g', 'k', 'i'];
const LIMIT = 1000;
const DAY_MS = 86400000;

/** A day as SAM.gov's `MM/dd/yyyy`. */
const mdy = ms => { const d = new Date(ms).toISOString(); return `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`; };
/** SAM.gov writes absent values as null and, in some answers, as the string "null". */
const val = v => (v === null || v === undefined || v === 'null' || String(v).trim() === '' ? null : String(v).trim());
const slug = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * SAM.gov contract opportunities (docs/sources.md § sam-gov): the Get Opportunities Public API v2, with a SAM.gov
 * account's public API key (`sam.API_KEY`, from the account's Account Details page; an api.data.gov key is refused).
 * Notices posted from `start` (a day), or from three days before `since`, narrowed by procurement types (`ptypes`:
 * `o` solicitation, `p` presolicitation, `k` combined, `r` sources sought, `a` award notice …), one NAICS code
 * (`naics`), words of the title (`title`) and an organization code (`organization`). 1 000 notices a read.
 *
 * Class `sam.opportunity.<type>` (`solicitation`, `award-notice` …). Key `<noticeId>:<FNV-1a of the type, title,
 * deadline and award>`: the API serves only a notice's latest version, so an amendment that moves the deadline or an
 * award added later is a new record. The key is in the query: the request has a `shownUrl` without it.
 */
export default {
    id: 'sam-gov',
    describe: 'SAM.gov Get Opportunities API v2: solicitations, award notices and other notices by type, NAICS, title; needs a SAM.gov API key',
    classes: ['sam.opportunity.*'],
    terms: 'sam-gov',
    needs: ['sam.API_KEY'],
    optional: [],
    minEvery: '6h',
    params: { start: 'string', ptypes: 'string[]?', naics: 'string?', title: 'string?', organization: 'string?' },
    requests({ start, ptypes, naics, title, organization }, { secrets, since } = {}) {
        const key = secret(secrets, 'sam.API_KEY', 'sam-gov');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(start ?? '')) throw new Error('sam-gov: start is a day (YYYY-MM-DD)');
        for (const p of ptypes ?? []) if (!PTYPES.includes(p)) throw new Error(`sam-gov: a ptype is one of ${PTYPES.join(', ')}`);
        const from = since ? Date.parse(since) - 3 * DAY_MS : Date.parse(start);
        // The API refuses a window longer than a year; the end is a year after the start (a filter, not the clock).
        const query = [['api_key', key], ['postedFrom', mdy(from)], ['postedTo', mdy(from + 364 * DAY_MS)], ['limit', LIMIT],
            ...(ptypes ?? []).map(p => ['ptype', p]), ['ncode', naics], ['title', title], ['organizationCode', organization]];
        return [keyedRequest(API, query, ['api_key'], { accept: 'application/json' })];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body?.opportunitiesData)) throw new Error(`sam-gov: ${body?.error?.message ?? body?.errorMessage ?? body?.message ?? 'not an opportunities answer'}`);
            if (Number(body.totalRecords) > (body.opportunitiesData.length + Number(body.offset ?? 0)) && body.opportunitiesData.length >= LIMIT)
                throw new Error(`sam-gov: ${body.totalRecords} notices match and ${LIMIT} came back; narrow the read`);
            for (const o of body.opportunitiesData) {
                const id = val(o.noticeId), type = val(o.type), posted = val(o.postedDate);
                if (!id || !type || !/^\d{4}-\d{2}-\d{2}$/.test(posted ?? '')) continue;
                const award = o.award && typeof o.award === 'object' ? {
                    date: val(o.award.date), number: val(o.award.number), amount: num(o.award.amount),
                    awardee: val(o.award.awardee?.name), uei: val(o.award.awardee?.ueiSAM),
                } : null;
                const path = val(o.fullParentPathName) ?? ([o.department, o.subTier, o.office].map(val).filter(Boolean).join('.') || null);
                const deadline = val(o.responseDeadLine);
                const place = o.placeOfPerformance && typeof o.placeOfPerformance === 'object'
                    ? { city: val(o.placeOfPerformance.city?.name), state: val(o.placeOfPerformance.state?.code), country: val(o.placeOfPerformance.country?.code) }
                    : null;
                records.push({
                    key: `${id}:${fnv32([type, val(o.title), deadline, award?.number, award?.amount].join('\u001f'))}`,
                    class: `sam.opportunity.${slug(type)}`,
                    at: posted,
                    title: clip(`${type}: ${val(o.title) ?? id}${path ? ` (${path.split('.')[0]})` : ''}${award?.amount != null ? `, $${award.amount.toLocaleString('en-US')} to ${award.awardee ?? '?'}` : ''}${deadline ? `, responses by ${deadline.slice(0, 10)}` : ''}`, 300),
                    about: `sam:${id}`,
                    data: {
                        noticeId: id,
                        title: val(o.title),
                        solicitation: val(o.solicitationNumber),
                        organization: path,
                        organizationCode: val(o.fullParentPathCode),
                        posted,
                        type,
                        baseType: val(o.baseType),
                        setAside: val(o.typeOfSetAsideDescription),
                        responseDeadline: deadline,
                        naics: val(o.naicsCode),
                        classification: val(o.classificationCode),
                        active: val(o.active) === 'Yes',
                        award,
                        currency: 'USD',
                        place,
                        url: val(o.uiLink),
                    },
                });
            }
        }
        return records;
    },
};
