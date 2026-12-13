/**
 * The New York Fed's markets data (docs/records.md § 2; adapter `nyfed-markets`). Rates are percent a year as
 * published (two decimals: `u` published); amounts are dollars (`scale` says a field's power of ten).
 */
const revised = { status: ['revised'], statusRule: 'revised when the Fed sets revisionIndicator "Y" (a rate republished after an error)' };

export default {
    'nyfed.reference-rate': {
        describe: 'One business day of an overnight reference rate the New York Fed administers (SOFR, EFFR, OBFR, TGCR, BGCR)',
        subject: 'rate (nyfed:<SOFR|EFFR|OBFR|TGCR|BGCR>)',
        at: 'the business day the rate is for (published the next business day about 08:00 New York time)',
        key: '<rate>:<date>:<value>',
        currency: 'USD',
        fields: {
            rate: { type: ['SOFR', 'EFFR', 'OBFR', 'TGCR', 'BGCR'], u: 'exact', semantic: 'id' },
            date: { type: 'date', u: 'exact', semantic: 'time' },
            value: { type: 'number', unit: '%', semantic: 'rate', u: 'published', describe: 'percentRate: the volume-weighted median' },
            p1: { type: 'number?', unit: '%', semantic: 'rate', u: 'published', describe: 'percentPercentile1' },
            p25: { type: 'number?', unit: '%', semantic: 'rate', u: 'published' },
            p75: { type: 'number?', unit: '%', semantic: 'rate', u: 'published' },
            p99: { type: 'number?', unit: '%', semantic: 'rate', u: 'published' },
            volume: { type: 'number?', unit: 'money', scale: 1e9, semantic: 'money', u: 'published', describe: 'volumeInBillions' },
            targetFrom: { type: 'number?', unit: '%', semantic: 'rate', u: 'exact', describe: "EFFR only: the FOMC's target range" },
            targetTo: { type: 'number?', unit: '%', semantic: 'rate', u: 'exact' },
        },
        quality: revised,
    },
    'nyfed.sofr-averages': {
        describe: 'The SOFR averages (30, 90, 180 days, compounded) and the SOFR index of one business day',
        subject: 'nyfed:SOFRAI',
        at: 'the business day',
        key: 'SOFRAI:<date>:<index>',
        fields: {
            date: { type: 'date', u: 'exact', semantic: 'time' },
            average30: { type: 'number?', unit: '%', semantic: 'rate', u: 'published' },
            average90: { type: 'number?', unit: '%', semantic: 'rate', u: 'published' },
            average180: { type: 'number?', unit: '%', semantic: 'rate', u: 'published' },
            index: { type: 'number', unit: '1', semantic: 'index', u: 'published', describe: '8 decimals; 1.0 on 2018-04-02' },
        },
        quality: revised,
    },
    'nyfed.repo-operation': {
        describe: "One Desk repo or reverse repo operation (the standing repo facility, the ON RRP) and its result",
        subject: 'nyfed:repo or nyfed:rrp',
        at: 'the operation date',
        key: '<operation id>:<auction status>:<accepted>',
        currency: 'USD',
        fields: {
            id: { type: 'string', u: 'exact', semantic: 'id' },
            type: { type: 'string', u: 'exact', semantic: 'code', describe: 'Repo or Reverse Repo' },
            status: { type: 'string?', u: 'exact', semantic: 'code', describe: 'auctionStatus' },
            date: { type: 'date', u: 'exact', semantic: 'time' },
            settlement: { type: 'date?', u: 'exact', semantic: 'time' },
            maturity: { type: 'date?', u: 'exact', semantic: 'time' },
            term: { type: 'string?', u: 'exact', semantic: 'text' },
            termDays: { type: 'integer?', unit: 'd', semantic: 'duration', u: 'exact' },
            method: { type: 'string?', u: 'exact', semantic: 'text' },
            submitted: { type: 'number?', unit: 'money', semantic: 'money', u: 'exact' },
            accepted: { type: 'number', unit: 'money', semantic: 'money', u: 'exact' },
            details: { type: 'object[]', u: 'published', describe: '[{ securityType, submitted, accepted (money), offeringRate, awardRate (%) }]' },
        },
    },
    'nyfed.seclending-operation': {
        describe: "One Desk securities lending operation (SOMA securities lent overnight) or extension",
        subject: 'nyfed:seclending',
        at: 'the operation date',
        key: '<operation id>:<auction status>:<accepted or extended>',
        currency: 'USD',
        fields: {
            id: { type: 'string', u: 'exact', semantic: 'id' },
            type: { type: 'string', u: 'exact', semantic: 'code', describe: 'Securities Lending or Extensions' },
            status: { type: 'string?', u: 'exact', semantic: 'code' },
            date: { type: 'date', u: 'exact', semantic: 'time' },
            settlement: { type: 'date?', u: 'exact', semantic: 'time' },
            maturity: { type: 'date?', u: 'exact', semantic: 'time' },
            submitted: { type: 'number?', unit: 'money', semantic: 'money', u: 'exact', describe: 'par' },
            accepted: { type: 'number?', unit: 'money', semantic: 'money', u: 'exact', describe: 'par' },
            extended: { type: 'number?', unit: 'money', semantic: 'money', u: 'exact', describe: 'par of loans extended' },
        },
    },
    'nyfed.primary-dealer': {
        describe: 'One week of one primary dealer statistics series (FR 2004), aggregated over the dealers',
        subject: 'nyfed:<key id>',
        at: 'the as-of date (a Wednesday)',
        key: '<key id>:<date>:<value>',
        currency: 'USD',
        fields: {
            series: { type: 'string', u: 'exact', semantic: 'id', describe: 'keyid, e.g. PDPOSGST-TOT' },
            date: { type: 'date', u: 'exact', semantic: 'time' },
            value: { type: 'number', unit: 'money', scale: 1e6, semantic: 'money', u: 'published', describe: 'millions of dollars' },
        },
    },
};
