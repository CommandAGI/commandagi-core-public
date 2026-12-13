/**
 * Classes of health records (docs/records.md § 2): FDA drug approvals, recalls and adverse-event counts (openFDA),
 * clinical studies (ClinicalTrials.gov) and CDC surveillance values (data.cdc.gov). Approvals, recalls and study records
 * are statements their publisher makes (`assertion: "reported"`). An adverse-event count is a count of reports, not of
 * events: FAERS reports are voluntary, duplicated and unverified, and the FDA says so on every answer.
 */
const reported = { assertion: 'reported' };
const text = (describe) => ({ type: 'string', u: 'exact', semantic: 'text', describe });
const textOrNull = (describe) => ({ type: 'string?', u: 'exact', semantic: 'text', describe });
const id = (describe) => ({ type: 'string', u: 'exact', semantic: 'id', describe });
const idOrNull = (describe) => ({ type: 'string?', u: 'exact', semantic: 'id', describe });
const day = (describe) => ({ type: 'date', u: 'exact', semantic: 'time', describe });
const dayOrNull = (describe) => ({ type: 'date?', u: 'exact', semantic: 'time', describe });
const list = (describe) => ({ type: 'string[]', u: 'exact', semantic: 'text', describe });

export default {
    'fda.drug.approval': {
        describe: 'An FDA approval of a drug application or of a supplement that adds an indication (Drugs@FDA, openFDA drug/drugsfda)',
        subject: 'the application (`fda:<NDA|ANDA|BLA><number>`)',
        at: 'the approval day (submission_status_date)',
        key: '<application>:<submission type>-<submission number>',
        fields: {
            application: id('NDA215866, BLA761137 …'),
            sponsor: text('the sponsor, as the FDA writes it'),
            brandNames: list('the products\' brand names'),
            genericNames: list('openFDA\'s generic names of the products'),
            submissionType: { type: ['ORIG', 'SUPPL'], u: 'exact', semantic: 'code', describe: 'the original application or a supplement' },
            submissionNumber: id('the submission number in its application'),
            submissionClass: textOrNull('the class (TYPE 1, EFFICACY …), with its description when the FDA gives one'),
            priority: textOrNull('STANDARD or PRIORITY review, when given'),
            approved: day('the day the FDA approved it'),
            documents: { type: 'string[]', u: 'exact', semantic: 'url', describe: 'the letter and label the FDA published' },
        },
        quality: reported,
    },
    'fda.enforcement': {
        describe: 'A recall the FDA reports in its weekly Enforcement Report (openFDA <category>/enforcement)',
        subject: 'the query (`fda:<category>:enforcement`)',
        at: 'the report date',
        key: 'the recall number',
        fields: {
            recall: id('the recall number (D-0001-2027 …)'),
            event: idOrNull('the recall event id'),
            category: { type: ['drug', 'device', 'food'], u: 'exact', semantic: 'code', describe: 'the openFDA category' },
            firm: text('the recalling firm'),
            classification: { type: ['Class I', 'Class II', 'Class III', 'Not Yet Classified', null], u: 'exact', semantic: 'code', describe: 'the FDA\'s health hazard class (I the most serious)' },
            status: textOrNull('Ongoing, Completed, Terminated'),
            product: text('the product description, clipped'),
            reason: textOrNull('the reason for the recall, clipped'),
            quantity: textOrNull('the product quantity, as written'),
            distribution: textOrNull('the distribution pattern, clipped'),
            voluntary: textOrNull('voluntary or mandated, as written'),
            initiated: dayOrNull('the day the recall started'),
            reported: day('the report date'),
            country: textOrNull('the firm\'s country'),
            state: textOrNull('the firm\'s state'),
        },
        quality: reported,
    },
    'fda.adverse-event.count': {
        describe: 'How many FAERS adverse-event reports that name a drug the FDA received on one day (openFDA drug/event, count=receivedate)',
        subject: 'the drug query (`fda:drug:event:<generic name>`)',
        at: 'the receive day',
        key: '<generic name>:<day>:<count>: a later release that counts more reports for the day is a new record',
        fields: {
            drug: text('the generic name the query names'),
            day: day('the day the FDA received the reports'),
            reports: { type: 'integer', semantic: 'count', u: 'exact', describe: 'reports received that day naming the drug: not events, not cases; duplicates and unverified reports are counted' },
            lastUpdated: dayOrNull('openFDA\'s last update of the dataset (meta.last_updated)'),
        },
        quality: reported,
    },
    'clinicaltrials.study': {
        describe: 'A clinical study as ClinicalTrials.gov shows it after one update by its sponsor (API v2 /studies)',
        subject: 'the study (`nct:<NCT number>`)',
        at: 'the last update\'s posting day',
        key: '<NCT number>:<last update posted>: each posted update is a new record',
        fields: {
            nct: id('the NCT number'),
            title: text('the brief title'),
            status: id('the overall status (RECRUITING, COMPLETED …)'),
            phases: { type: 'string[]', u: 'exact', semantic: 'code', describe: 'PHASE1, PHASE2 … (empty for an observational study)' },
            studyType: textOrNull('INTERVENTIONAL, OBSERVATIONAL …'),
            sponsor: text('the lead sponsor'),
            sponsorClass: textOrNull('INDUSTRY, NIH, OTHER …'),
            conditions: list('the conditions studied'),
            interventions: list('the interventions\' names'),
            enrollment: { type: 'integer?', semantic: 'count', u: 'exact', describe: 'the enrollment the record states' },
            enrollmentType: textOrNull('ESTIMATED or ACTUAL'),
            start: textOrNull('the start date as written (a day or a month)'),
            primaryCompletion: textOrNull('the primary completion date as written (a day or a month)'),
            firstPosted: dayOrNull('the day the study was first posted'),
            lastUpdated: day('the day this update was posted'),
            hasResults: { type: 'boolean', u: 'exact', describe: 'results are posted' },
            url: { type: 'string', u: 'exact', semantic: 'url' },
        },
        quality: reported,
    },
    'cdc.observation': {
        describe: 'One value of one measure of a data.cdc.gov dataset for one period and one set of dimension values (a pathogen, a place)',
        subject: 'the dataset (`cdc:<dataset id>`)',
        at: 'the row\'s date (the week\'s end for a weekly dataset)',
        key: '<dataset>:<dimension values>:<measure>:<date>:<value as written>: a revised value is a new record',
        fields: {
            dataset: id('the Socrata dataset id (seuz-s2cv …)'),
            date: day('the row\'s date'),
            dims: { type: 'object', u: 'exact', describe: 'the dimension columns the monitor names, with their values ({ pathogen: "RSV", geography: "United States" })' },
            measure: id('the measure column'),
            value: { type: 'number', unit: 'as-data', semantic: 'quantity', u: 'published', describe: 'the value, in data.unit' },
            unit: { type: 'string', u: 'exact', semantic: 'text', describe: 'the unit the monitor names (% …)' },
        },
    },
};
