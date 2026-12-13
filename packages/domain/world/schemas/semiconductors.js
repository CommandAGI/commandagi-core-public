/**
 * Classes of the semiconductor industry (docs/records.md § 2): a listed company's monthly revenue as it reports it to
 * its exchange (TWSE's monthly revenue summary). The company reports the figure: `reported`.
 */
const twd = describe => ({ type: 'number?', unit: 'money', semantic: 'money', u: 'published', describe: `${describe}, in thousands of the currency (TWSE writes 仟元)` });
const pct = describe => ({ type: 'number?', unit: '%', semantic: 'ratio', u: 'none-given', describe });

export default {
    'semi.monthly-revenue': {
        describe: "A listed company's revenue of one month, as it reports it to the exchange (unaudited)",
        subject: '`twse:<stock code>`',
        at: "the month's first day",
        key: '<code>:<month>:<revenue>',
        currency: 'TWD',
        fields: {
            code: { type: 'string', u: 'exact', semantic: 'id', describe: 'the stock code (2330)' },
            name: { type: 'string', u: 'exact', semantic: 'text', describe: "the company's short name as the exchange writes it" },
            industry: { type: 'string?', u: 'exact', semantic: 'code', describe: "the exchange's industry (半導體業 …)" },
            month: { type: 'date', u: 'exact', semantic: 'time', describe: "the month's first day" },
            revenue: twd('the month'),
            priorMonth: twd('the month before'),
            priorYear: twd('the same month a year before'),
            momPct: pct('change on the month before, as the exchange computes it'),
            yoyPct: pct('change on the same month a year before'),
            cumulative: twd('the year to date'),
            cumulativePriorYear: twd('the same months a year before'),
            cumulativeYoyPct: pct('change of the year to date'),
            note: { type: 'string?', u: 'exact', semantic: 'text', describe: "the company's remark (備註), clipped to 300 characters" },
            published: { type: 'date', u: 'exact', semantic: 'time', describe: 'the day the exchange made the table (出表日期)' },
        },
        quality: { assertion: 'reported' },
    },
};
