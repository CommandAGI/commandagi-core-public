import { clip, clocked, daysBefore, json } from './text.js';

/** The pieces the API answers (its `fields`), so a study is a few hundred bytes and not the whole record. */
const FIELDS = ['NCTId', 'BriefTitle', 'OverallStatus', 'Phase', 'StudyType', 'LeadSponsorName', 'LeadSponsorClass', 'Condition', 'InterventionName',
    'EnrollmentCount', 'EnrollmentType', 'StartDate', 'PrimaryCompletionDate', 'StudyFirstPostDate', 'LastUpdatePostDate', 'HasResults'];
const isDay = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d ?? ''));

/**
 * ClinicalTrials.gov API v2 `/studies` (docs/sources.md § clinicaltrials), keyless: the studies of a lead `sponsor`, of a
 * `condition`, or matching `query` (the API's search terms), newest update first, 100 a read; with `since`, the studies
 * whose last update was posted from three days before it. Each posted update of a study is a record (key: NCT number
 * and update day).
 */
export default {
    id: 'clinicaltrials',
    describe: 'ClinicalTrials.gov API v2: new and updated studies by lead sponsor, condition or search terms; keyless',
    classes: ['clinicaltrials.study'],
    terms: 'clinicaltrials',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { sponsor: 'string?', condition: 'string?', query: 'string?' },
    requests({ sponsor, condition, query }, { since } = {}) {
        if (!sponsor && !condition && !query) throw new Error('clinicaltrials: name a sponsor, a condition or a query');
        const q = new URLSearchParams();
        if (sponsor) q.set('query.lead', sponsor);
        if (condition) q.set('query.cond', condition);
        if (query) q.set('query.term', query);
        if (since) q.set('filter.advanced', `AREA[LastUpdatePostDate]RANGE[${daysBefore(since, 3)},MAX]`);
        q.set('fields', FIELDS.join(','));
        q.set('sort', 'LastUpdatePostDate:desc');
        q.set('pageSize', '100');
        return [{ url: `https://clinicaltrials.gov/api/v2/studies?${q}`, headers: { accept: 'application/json' } }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.studies)) throw new Error('clinicaltrials: no studies in the answer');
            for (const study of body.studies) {
                const p = study.protocolSection ?? {};
                const nct = p.identificationModule?.nctId;
                const status = p.statusModule ?? {};
                const updated = status.lastUpdatePostDateStruct?.date;
                if (!nct || !isDay(updated)) continue;
                const design = p.designModule ?? {};
                const sponsor = p.sponsorCollaboratorsModule?.leadSponsor ?? {};
                const phases = design.phases ?? [];
                const title = p.identificationModule.briefTitle ?? nct;
                const firstPosted = status.studyFirstPostDateStruct?.date;
                records.push({
                    key: `${nct}:${updated}`,
                    class: 'clinicaltrials.study',
                    at: updated,
                    title: clip(`${nct} (${[phases.join('/'), status.overallStatus].filter(Boolean).join(', ')}): ${title}, ${firstPosted === updated ? 'first posted' : 'updated'} ${updated}`, 300),
                    about: `nct:${nct}`,
                    data: {
                        nct, title, status: status.overallStatus ?? 'UNKNOWN', phases, studyType: design.studyType ?? null,
                        sponsor: sponsor.name ?? '', sponsorClass: sponsor.class ?? null,
                        conditions: p.conditionsModule?.conditions ?? [],
                        interventions: [...new Set((p.armsInterventionsModule?.interventions ?? []).map(i => i.name).filter(Boolean))],
                        enrollment: Number.isInteger(design.enrollmentInfo?.count) ? design.enrollmentInfo.count : null,
                        enrollmentType: design.enrollmentInfo?.type ?? null,
                        start: status.startDateStruct?.date ?? null, primaryCompletion: status.primaryCompletionDateStruct?.date ?? null,
                        firstPosted: isDay(firstPosted) ? firstPosted : null, lastUpdated: updated,
                        hasResults: study.hasResults === true, url: `https://clinicaltrials.gov/study/${nct}`,
                    },
                });
            }
        }
        return clocked(records);
    },
};
