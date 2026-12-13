import { json, num, DAY_CLOCK } from './text.js';

const BASE = 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/dts';

/**
 * The Daily Treasury Statement (Fiscal Data, keyless). `cash`: the Treasury General Account's balance each day, with
 * the day's total deposits and withdrawals (Table I). `flows`: the day's deposits and withdrawals of named categories
 * (Table II: withheld taxes, debt issued and redeemed, Medicaid …), each with its month and fiscal year to date. The
 * statement prints millions of dollars.
 */
export default {
    id: 'treasury-dts',
    describe: "US Treasury General Account balance and the day's deposits and withdrawals by category (Daily Treasury Statement, Fiscal Data), keyless",
    classes: ['treasury.dts.cash', 'treasury.dts.flow'],
    terms: 'treasury',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { kind: ['cash', 'flows'], categories: 'string[]?' },
    requests(params) {
        // cash: 4 rows a day, the newest 10 days. flows: about 180 rows a day, the newest 5 days; categories are
        // filtered here, because a category's name may hold a comma that Fiscal Data's `in:( … )` filter splits.
        return params.kind === 'cash'
            ? [{ url: `${BASE}/operating_cash_balance?sort=-record_date,src_line_nbr&page%5Bsize%5D=40`, headers: { accept: 'application/json' } }]
            : [{ url: `${BASE}/deposits_withdrawals_operating_cash?sort=-record_date,src_line_nbr&page%5Bsize%5D=1000`, headers: { accept: 'application/json' } }];
    },
    parse(params, responses) {
        const rows = responses.flatMap(r => json(r).data ?? []);
        return params.kind === 'cash' ? cash(rows) : flows(rows, params.categories ?? null);
    },
};

// Table I's four lines by the words they start with; the statement prints the day's amounts in `open_today_bal`.
const LINES = [['Treasury General Account (TGA) Opening Balance', 'opening'], ['Total TGA Deposits', 'deposits'], ['Total TGA Withdrawals', 'withdrawals'], ['Treasury General Account (TGA) Closing Balance', 'closing']];

function cash(rows) {
    const days = new Map();
    for (const r of rows) {
        const line = LINES.find(([words]) => (r.account_type ?? '').startsWith(words));
        if (!line) continue;
        if (!days.has(r.record_date)) days.set(r.record_date, {});
        days.get(r.record_date)[line[1]] = r.open_today_bal;
    }
    const records = [];
    for (const [date, printed] of days) {
        const closing = num(printed.closing);
        if (closing === null) continue;
        records.push({
            key: `${date}:${printed.closing}`,
            class: 'treasury.dts.cash',
            at: date,
            title: `Treasury General Account ${date}: closing $${printed.closing} million`,
            about: 'treasury:tga',
            data: { date, opening: num(printed.opening), deposits: num(printed.deposits), withdrawals: num(printed.withdrawals), closing },
            quality: { clock: DAY_CLOCK },
        });
    }
    return records;
}

function flows(rows, categories) {
    const records = [];
    for (const r of rows) {
        const category = r.transaction_catg;
        // A null category is the table's total line: `cash` reads the totals.
        if (!category || category === 'null') continue;
        if (categories && !categories.includes(category)) continue;
        const today = num(r.transaction_today_amt);
        if (today === null) continue;
        const type = r.transaction_type === 'Deposits' ? 'deposit' : r.transaction_type === 'Withdrawals' ? 'withdrawal' : null;
        if (!type) continue;
        records.push({
            key: `${r.record_date}:${type}:${category}:${r.transaction_today_amt}`,
            class: 'treasury.dts.flow',
            at: r.record_date,
            title: `${r.record_date} ${type} ${category}: $${r.transaction_today_amt} million`,
            about: 'treasury:dts',
            data: { date: r.record_date, type, category, today, monthToDate: num(r.transaction_mtd_amt), fiscalYearToDate: num(r.transaction_fytd_amt) },
            quality: { clock: DAY_CLOCK },
        });
    }
    return records;
}
