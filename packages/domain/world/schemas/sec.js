/**
 * SEC EDGAR records (docs/records.md § 2): a company's filings (the submissions JSON) and its XBRL facts
 * (companyfacts). A filing is a statement its filer makes; a fact is a figure the company reports in a filing. Both
 * are `assertion: "reported"`: EDGAR publishes them as filed, and the SEC does not check them. A fact reported again in
 * a later filing (a restatement) is a new record beside the one it restates.
 */
const reported = { assertion: 'reported' };

export default {
    'sec.filing.*': {
        describe: "A filing in a company's EDGAR submissions; the rest of the class is the form in lower case (4, 10-q, 13f-hr, sc-13g-a …), and an 8-K adds .item-<n> per item (sec.filing.8-k.item-2.02.item-9.01)",
        subject: 'the filer (`cik:<CIK, 10 digits>`)',
        at: "EDGAR's acceptanceDateTime",
        key: 'the accession number',
        fields: {
            cik: { type: 'string', u: 'exact', semantic: 'id', describe: 'the CIK, 10 digits' },
            company: { type: 'string', u: 'exact', semantic: 'text', describe: "the filer's name in EDGAR" },
            accession: { type: 'string', u: 'exact', semantic: 'id', describe: 'the accession number' },
            form: { type: 'string', u: 'exact', semantic: 'code', describe: 'the form as EDGAR writes it (8-K, 10-K/A, SC 13G …)' },
            filedAt: { type: 'time', u: 'exact', semantic: 'time', describe: 'acceptanceDateTime' },
            filingDate: { type: 'date', u: 'exact', semantic: 'time' },
            reportDate: { type: 'date?', u: 'exact', semantic: 'time', describe: 'the period or event the filing reports' },
            items: { type: 'string[]', u: 'exact', semantic: 'code', codes: 'sec.8-k-item', describe: 'the 8-K items (2.02, 9.01 …) in EDGAR\'s order; empty for other forms' },
            document: { type: 'string?', u: 'exact', semantic: 'url', describe: "the primary document's URL" },
            description: { type: 'string?', u: 'exact', semantic: 'text', describe: 'primaryDocDescription' },
            size: { type: 'integer', unit: 'By', semantic: 'count', u: 'exact', describe: 'the size of the filing in bytes' },
        },
        quality: { ...reported, clock: 'acceptanceDateTime to the second: { sd: 500 }' },
    },
    'sec.indexed.*': {
        describe: "A filing as EDGAR's daily form index lists it (form.YYYYMMDD.idx); the rest of the class is the form in lower case, as in sec.filing.*",
        subject: 'the filer (`cik:<CIK, 10 digits>`)',
        at: 'the day it was filed',
        key: 'the accession number',
        fields: {
            cik: { type: 'string', u: 'exact', semantic: 'id', describe: 'the CIK, 10 digits' },
            company: { type: 'string', u: 'exact', semantic: 'text', describe: "the filer's name in the index" },
            accession: { type: 'string', u: 'exact', semantic: 'id', describe: 'the accession number' },
            form: { type: 'string', u: 'exact', semantic: 'code', describe: 'the form as EDGAR writes it (8-K, 10-K/A, SCHEDULE 13G …)' },
            filingDate: { type: 'date', u: 'exact', semantic: 'time', describe: 'the day it was filed' },
            indexDay: { type: 'date', u: 'exact', semantic: 'time', describe: 'the day of the index that listed it (a late dissemination lists an older filing)' },
            document: { type: 'string', u: 'exact', semantic: 'url', describe: "the filing's complete submission text file" },
        },
        quality: { ...reported },
    },
    'sec.fact.*': {
        describe: "One value of one XBRL concept a company reported in one filing (companyfacts); the rest of the class is the concept's name as XBRL writes it (NetIncomeLoss, Assets …)",
        subject: 'the filer (`cik:<CIK, 10 digits>`)',
        at: "the period's end",
        key: '<taxonomy>:<concept>:<unit>:<start/end for a duration, end for an instant>:<accession>',
        fields: {
            cik: { type: 'string', u: 'exact', semantic: 'id', describe: 'the CIK, 10 digits' },
            company: { type: 'string', u: 'exact', semantic: 'text', describe: 'entityName' },
            taxonomy: { type: 'string', u: 'exact', semantic: 'code', describe: 'us-gaap, ifrs-full, dei, srt' },
            concept: { type: 'string', u: 'exact', semantic: 'id', describe: 'the concept name' },
            label: { type: 'string?', u: 'exact', semantic: 'text', describe: "the concept's label" },
            unit: { type: 'string', u: 'exact', semantic: 'text', describe: 'the XBRL unit (USD, USD/shares, shares …)' },
            start: { type: 'date?', u: 'exact', semantic: 'time', describe: 'the start of a duration; null for an instant' },
            end: { type: 'date', u: 'exact', semantic: 'time', describe: 'the end of the period, or the instant' },
            value: { type: 'number', unit: 'as-data', semantic: 'quantity', u: 'none-given', describe: "val, in data.unit, as the filing tags it; companyfacts leaves out XBRL's decimals, so its rounding is not given" },
            accession: { type: 'string', u: 'exact', semantic: 'id', describe: 'the filing that reports the value' },
            form: { type: 'string', u: 'exact', semantic: 'code', describe: 'that filing\'s form (10-Q, 10-K …)' },
            fy: { type: 'integer?', u: 'exact', describe: "the filing's fiscal year (not the period's)" },
            fp: { type: 'string?', u: 'exact', semantic: 'code', describe: "the filing's fiscal period: Q1, Q2, Q3, FY" },
            filed: { type: 'date', u: 'exact', semantic: 'time' },
            frame: { type: 'string?', u: 'exact', semantic: 'code', describe: "EDGAR's calendar frame of the value (CY2026Q1, CY2025Q4I for an instant); null when the value is not the one EDGAR picks for a frame" },
        },
        quality: { ...reported, status: ['revised'], statusRule: 'revised when an earlier filing in the same answer reported another value for the same concept, unit and period (a restatement)' },
    },
};
