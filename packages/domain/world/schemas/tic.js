/** Treasury International Capital data (docs/records.md § 2; adapter `treasury-tic`). */
export default {
    'tic.holding': {
        describe: 'Holdings of US Treasury securities by one foreign country (or a total) at the end of one month (TIC SLT Table 5)',
        subject: 'country (country:<ISO>) or a total row (tic:<row>)',
        at: "the month's first day (holdings are at the month's end)",
        key: '<row>:<month>:<value>',
        currency: 'USD',
        fields: {
            holder: { type: 'string', u: 'exact', semantic: 'text', describe: "the table's row label (China, Mainland; Grand Total …)" },
            country: { type: 'string?', u: 'exact', semantic: 'code', describe: 'ISO 3166-1 alpha-2; null for a total row' },
            month: { type: 'string', u: 'exact', semantic: 'time', describe: 'YYYY-MM' },
            value: { type: 'number', unit: 'money', scale: 1e9, semantic: 'money', u: 'published', describe: 'billions of dollars, one decimal' },
            official: { type: 'boolean', u: 'exact', describe: 'an "Of Which: Foreign Official" row' },
        },
        // Treasury revises the past 12 months in its January, April, July and October releases and the past 3
        // months in the others; a changed value is a new record. Custody attribution makes country figures imprecise.
        quality: { status: ['revised'], statusRule: 'none from the table: a later value of the same row and month is a revision' },
    },
};
