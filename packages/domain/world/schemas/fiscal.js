/**
 * The US federal budget as the Treasury reports it (docs/records.md § 2; adapters `treasury-mts`, `treasury-dts`):
 * the Monthly Treasury Statement's receipts, outlays and deficit, and the Daily Treasury Statement's cash.
 */
const millions = (describe) => ({ type: 'number?', unit: 'money', scale: 1e6, semantic: 'money', u: 'published', describe });

export default {
    'treasury.mts': {
        describe: 'Federal receipts, outlays and the deficit of one month, or of the fiscal year to a month (Monthly Treasury Statement Table 1)',
        subject: 'treasury:mts',
        at: "the month's first day; for the year to date, the fiscal year's first day (October 1)",
        key: '<YYYY-MM>:<deficit as printed>, or FY<year>:ytd:<YYYY-MM>:<deficit as printed>',
        currency: 'USD',
        fields: {
            fiscalYear: { type: 'integer', u: 'exact', semantic: 'time', describe: 'the fiscal year (October to September), by the year it ends in' },
            period: { type: ['month', 'year-to-date'], u: 'exact', describe: 'one month, or the fiscal year from October to `month`' },
            month: { type: 'string', u: 'exact', semantic: 'time', describe: 'YYYY-MM: the month, or the last month of the year to date' },
            receipts: { type: 'number', unit: 'money', semantic: 'money', u: 'exact', describe: 'current_month_gross_rcpt_amt, dollars to the cent' },
            outlays: { type: 'number', unit: 'money', semantic: 'money', u: 'exact', describe: 'current_month_gross_outly_amt, dollars to the cent' },
            deficit: { type: 'number', unit: 'money', semantic: 'money', u: 'exact', describe: 'current_month_dfct_sur_amt: outlays less receipts; a surplus is negative' },
        },
    },
    'treasury.dts.cash': {
        describe: "The Treasury General Account's balance at the end of one day, and the day's total deposits and withdrawals (Daily Treasury Statement Table I)",
        subject: 'treasury:tga',
        at: 'the statement day',
        key: '<date>:<closing as printed>',
        currency: 'USD',
        fields: {
            date: { type: 'date', u: 'exact', semantic: 'time', describe: 'record_date' },
            opening: millions('the opening balance, millions of dollars'),
            deposits: millions("the day's total deposits (Table II), millions of dollars"),
            withdrawals: millions("the day's total withdrawals (Table II), millions of dollars"),
            closing: { type: 'number', unit: 'money', scale: 1e6, semantic: 'money', u: 'published', describe: 'the closing balance, millions of dollars' },
        },
    },
    'treasury.dts.flow': {
        describe: "One category's deposits or withdrawals of the Treasury General Account on one day (Daily Treasury Statement Table II)",
        subject: 'treasury:dts',
        at: 'the statement day',
        key: '<date>:<deposit|withdrawal>:<category>:<today as printed>',
        currency: 'USD',
        fields: {
            date: { type: 'date', u: 'exact', semantic: 'time', describe: 'record_date' },
            type: { type: ['deposit', 'withdrawal'], u: 'exact' },
            category: { type: 'string', u: 'exact', semantic: 'code', describe: "the statement's category as printed (Taxes - Withheld Individual/FICA)" },
            today: { type: 'number', unit: 'money', scale: 1e6, semantic: 'money', u: 'published', describe: 'the day, millions of dollars' },
            monthToDate: millions('the month to date, millions of dollars'),
            fiscalYearToDate: millions('the fiscal year to date, millions of dollars'),
        },
    },
};
