import { json, num, MONTHS, ymd, DAY_CLOCK } from './text.js';

/**
 * The Monthly Treasury Statement, Table 1 (Fiscal Data, keyless): receipts, outlays and the deficit of each month of
 * the fiscal year, and the year to date. Each statement repeats the months before it; a month's key holds its values,
 * so a repeat is dropped and a changed value is a new record.
 */
export default {
    id: 'treasury-mts',
    describe: 'US federal receipts, outlays and deficit by month and fiscal year to date (Monthly Treasury Statement Table 1, Fiscal Data), keyless',
    classes: ['treasury.mts'],
    terms: 'treasury',
    needs: [],
    optional: [],
    minEvery: '6h',
    params: {},
    requests() {
        // 60 rows: the newest statement (27 rows: two fiscal years' headings, months and year-to-date lines) and the one before.
        return [{ url: 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/mts/mts_table_1?sort=-record_date,src_line_nbr&page%5Bsize%5D=60', headers: { accept: 'application/json' } }];
    },
    parse(_params, responses) {
        const records = [];
        for (const response of responses) {
            const rows = json(response).data ?? [];
            // A fiscal year's heading row ("FY 2026") is the parent of its months and its year-to-date line.
            const years = new Map();
            for (const r of rows) {
                const m = /^FY (\d{4})$/.exec(r.classification_desc ?? '');
                if (m) years.set(`${r.record_date}:${r.classification_id}`, Number(m[1]));
            }
            const byParent = new Map();
            for (const r of rows) {
                const fy = years.get(`${r.record_date}:${r.parent_id}`);
                if (!fy) continue;
                const k = `${r.record_date}:${r.parent_id}`;
                if (!byParent.has(k)) byParent.set(k, { fy, months: [], ytd: null });
                const month = MONTHS.indexOf(r.classification_desc);
                if (month >= 0) byParent.get(k).months.push({ r, month: month + 1 });
                else if (r.classification_desc === 'Year-to-Date') byParent.get(k).ytd = r;
            }
            for (const { fy, months, ytd } of byParent.values()) {
                // Fiscal year N runs from October of N−1 to September of N.
                const yearOf = m => (m >= 10 ? fy - 1 : fy);
                for (const { r, month } of months) {
                    const record = row(r, fy, 'month', ymd(yearOf(month), month, 1).slice(0, 7));
                    if (record) records.push(record);
                }
                if (ytd && months.length) {
                    const last = months.reduce((a, b) => ((yearOf(a.month) * 12 + a.month) > (yearOf(b.month) * 12 + b.month) ? a : b));
                    const record = row(ytd, fy, 'year-to-date', ymd(yearOf(last.month), last.month, 1).slice(0, 7));
                    if (record) records.push(record);
                }
            }
        }
        // Each statement repeats the months before it: one record per key.
        return [...new Map(records.map(r => [r.key, r])).values()];
    },
};

function row(r, fy, period, month) {
    const receipts = num(r.current_month_gross_rcpt_amt), outlays = num(r.current_month_gross_outly_amt), deficit = num(r.current_month_dfct_sur_amt);
    if (receipts === null || outlays === null || deficit === null) return null;
    const ytd = period === 'year-to-date';
    const at = ytd ? ymd(fy - 1, 10, 1) : `${month}-01`;
    const word = deficit >= 0 ? 'deficit' : 'surplus';
    return {
        key: `${ytd ? `FY${fy}:ytd:${month}` : month}:${r.current_month_dfct_sur_amt}`,
        class: 'treasury.mts',
        at,
        title: ytd
            ? `FY${fy} to ${month}: receipts $${r.current_month_gross_rcpt_amt}, outlays $${r.current_month_gross_outly_amt}, ${word} $${Math.abs(deficit).toFixed(2)}`
            : `${month} (FY${fy}): receipts $${r.current_month_gross_rcpt_amt}, outlays $${r.current_month_gross_outly_amt}, ${word} $${Math.abs(deficit).toFixed(2)}`,
        about: 'treasury:mts',
        data: { fiscalYear: fy, period, month, receipts, outlays, deficit },
        quality: { clock: DAY_CLOCK },
    };
}
