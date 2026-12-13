import { clocked, json, num } from './text.js';

/** Debt to the Penny (Fiscal Data, keyless): the total public debt outstanding, one record per business day. */
export default {
    id: 'treasury-debt',
    describe: 'US total public debt outstanding, daily (Fiscal Data Debt to the Penny), keyless',
    classes: ['treasury.debt'],
    terms: 'treasury',
    needs: [],
    optional: [],
    minEvery: '6h',
    params: {},
    requests() {
        return [{ url: 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/debt_to_penny?sort=-record_date&page%5Bsize%5D=30', headers: { accept: 'application/json' } }];
    },
    parse(_params, responses) {
        const records = [];
        for (const response of responses) {
            for (const row of json(response).data ?? []) {
                const total = num(row.tot_pub_debt_out_amt);
                if (total === null) continue;
                records.push({
                    key: row.record_date,
                    class: 'treasury.debt',
                    at: row.record_date,
                    title: `Total public debt outstanding ${row.record_date}: $${row.tot_pub_debt_out_amt}`,
                    about: 'treasury:debt',
                    data: { date: row.record_date, total, heldByPublic: num(row.debt_held_public_amt), intragovernmental: num(row.intragov_hold_amt) },
                });
            }
        }
        return clocked(records);
    },
};
