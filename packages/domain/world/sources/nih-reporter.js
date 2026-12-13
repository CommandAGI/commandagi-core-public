import { clip, json } from './text.js';

const API = 'https://api.reporter.nih.gov/v2/projects/search';
const LIMIT = 500;
const MAX_PAGES = 10;
const DAY_MS = 86400000;
const INCLUDE = ['ApplId', 'ProjectNum', 'CoreProjectNum', 'FiscalYear', 'ProjectTitle', 'Organization', 'ActivityCode', 'AwardType', 'AwardAmount',
    'AwardNoticeDate', 'ProjectStartDate', 'ProjectEndDate', 'ContactPiName', 'AgencyIcAdmin', 'OpportunityNumber', 'ProjectDetailUrl', 'IsNew'];

const dayOf = text => (/^\d{4}-\d{2}-\d{2}/.test(String(text ?? '')) ? String(text).slice(0, 10) : null);

function body({ activityCodes, start }, since, offset) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start ?? '')) throw new Error('nih-reporter: start is a day (YYYY-MM-DD)');
    const from = Math.max(Date.parse(start), since ? Date.parse(since) - 7 * DAY_MS : 0);
    // The search needs both ends; the end is 90 days after the start (a filter, not the clock).
    const range = { from_date: new Date(from).toISOString().slice(0, 10), to_date: new Date(from + 90 * DAY_MS).toISOString().slice(0, 10) };
    return JSON.stringify({
        criteria: { award_notice_date: range, ...(activityCodes?.length ? { activity_codes: activityCodes } : {}) },
        include_fields: INCLUDE, offset, limit: LIMIT, sort_field: 'award_notice_date', sort_order: 'desc',
    });
}
const request = (params, since, offset) => ({ url: API, method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: body(params, since, offset) });

/**
 * NIH RePORTER's projects search (docs/sources.md § nih-reporter), keyless JSON by POST: the awards NIH (and the other
 * HHS agencies RePORTER holds) gave from `start`, or a week before `since`, by award notice date, narrowed by activity
 * codes (`activityCodes`: R43, R44 are SBIR, R41, R42 STTR). 500 a page, at most 10 pages. RePORTER asks for one
 * request a second at most: a read is a few.
 *
 * Class `nih.project`. Key: the application id (an award's new budget year is a new application).
 */
export default {
    id: 'nih-reporter',
    describe: 'NIH RePORTER: awards by award notice date and activity code (R43/R44 SBIR, R41/R42 STTR); keyless',
    classes: ['nih.project'],
    terms: 'nih-reporter',
    needs: [],
    optional: [],
    minEvery: '1d',
    rate: { by: 'nih-reporter', limits: [{ per: '1m', max: 30 }] },
    params: { start: 'string', activityCodes: 'string[]?' },
    requests(params, { since } = {}) {
        return [request(params, since, 0)];
    },
    more(params, responses, { since } = {}) {
        const total = Number(json(responses[0])?.meta?.total ?? 0);
        const pages = Math.min(Math.ceil(total / LIMIT), MAX_PAGES);
        return Array.from({ length: Math.max(pages - 1, 0) }, (_, i) => request(params, since, (i + 1) * LIMIT));
    },
    parse(_params, responses) {
        const records = [], seen = new Set();
        for (const response of responses) {
            const out = json(response);
            if (!Array.isArray(out?.results)) throw new Error('nih-reporter: not a projects answer');
            for (const p of out.results) {
                const id = p.appl_id != null ? String(p.appl_id) : null, notice = dayOf(p.award_notice_date);
                if (!id || !notice || seen.has(id)) continue;
                seen.add(id);
                const org = p.organization ?? {};
                const amount = Number.isFinite(p.award_amount) ? p.award_amount : null;
                records.push({
                    key: id,
                    class: 'nih.project',
                    at: notice,
                    title: clip(`${p.activity_code ?? 'NIH'} ${p.project_num ?? id}: ${org.org_name ?? '?'}${amount != null ? `, $${amount.toLocaleString('en-US')}` : ''}: ${p.project_title ?? ''}`, 300),
                    about: `nih:${p.core_project_num ?? p.project_num ?? id}`,
                    data: {
                        applId: id,
                        project: p.project_num ?? null,
                        coreProject: p.core_project_num ?? null,
                        title: p.project_title ? clip(p.project_title, 300) : null,
                        organization: org.org_name ?? null,
                        state: org.org_state ?? null,
                        country: org.org_country ?? null,
                        activityCode: p.activity_code ?? null,
                        awardType: p.award_type ?? null,
                        fiscalYear: Number.isInteger(p.fiscal_year) ? p.fiscal_year : null,
                        amount,
                        currency: 'USD',
                        noticeDate: notice,
                        start: dayOf(p.project_start_date),
                        end: dayOf(p.project_end_date),
                        investigator: p.contact_pi_name ?? null,
                        institute: p.agency_ic_admin?.abbreviation ?? null,
                        opportunity: p.opportunity_number ?? null,
                        isNew: typeof p.is_new === 'boolean' ? p.is_new : null,
                        url: p.project_detail_url ?? `https://reporter.nih.gov/project-details/${id}`,
                    },
                });
            }
        }
        return records;
    },
};
