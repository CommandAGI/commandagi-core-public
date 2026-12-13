import { clocked, json, num } from './text.js';

/** Fields known when Treasury announces an auction (Fiscal Data's own names). */
const ANNOUNCED = ['cusip', 'security_type', 'security_term', 'auction_date', 'issue_date', 'maturity_date', 'announcemt_date', 'offering_amt', 'reopening', 'auction_format', 'closing_time_comp', 'closing_time_noncomp', 'cash_management_bill_cmb', 'floating_rate', 'inflation_index_security', 'int_rate', 'pdf_filenm_announcemt'];
/** Fields the auction's result adds. */
const RESULT = ['high_yield', 'high_discnt_rate', 'high_investment_rate', 'high_price', 'int_rate', 'bid_to_cover_ratio', 'total_tendered', 'total_accepted', 'comp_accepted', 'primary_dealer_accepted', 'direct_bidder_accepted', 'indirect_bidder_accepted', 'soma_accepted', 'pdf_filenm_comp_results'];
const TEXT = new Set(['cusip', 'security_type', 'security_term', 'auction_date', 'issue_date', 'maturity_date', 'announcemt_date', 'reopening', 'auction_format', 'closing_time_comp', 'closing_time_noncomp', 'cash_management_bill_cmb', 'floating_rate', 'inflation_index_security', 'pdf_filenm_announcemt', 'pdf_filenm_comp_results']);

function pick(row, fields) {
    const data = {};
    for (const f of fields) {
        const v = row[f];
        if (v == null || v === 'null' || v === '') continue;
        data[f] = TEXT.has(f) ? v : num(v);
    }
    return data;
}

/**
 * Treasury marketable securities auctions from Fiscal Data's `auctions_query` (keyless): the newest 100 by auction date,
 * which holds the announced auctions ahead and the held ones of the last weeks. One row gives up to two records: the
 * announcement, then the result once `total_accepted` is published.
 */
export default {
    id: 'treasury-auctions',
    describe: 'US Treasury auctions, announced and held (Fiscal Data auctions_query), keyless',
    classes: ['treasury.auction.announced', 'treasury.auction.result'],
    terms: 'treasury',
    needs: [],
    optional: [],
    minEvery: '15m',
    params: { type: 'string?' },
    requests({ type } = {}) {
        const filter = type ? `&filter=security_type:eq:${encodeURIComponent(type)}` : '';
        return [{ url: `https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/od/auctions_query?sort=-auction_date&page%5Bsize%5D=100${filter}`, headers: { accept: 'application/json' } }];
    },
    parse(_params, responses) {
        const records = [];
        for (const response of responses) {
            for (const row of json(response).data ?? []) {
                const name = `${row.security_term} ${row.security_type} ${row.cusip}`;
                const announced = pick(row, ANNOUNCED);
                records.push({
                    key: `${row.cusip}:${row.auction_date}:announced`,
                    class: 'treasury.auction.announced',
                    at: row.announcemt_date,
                    title: `${name}: auction ${row.auction_date} announced, offering ${row.offering_amt}`,
                    about: `cusip:${row.cusip}`,
                    data: announced,
                });
                if (num(row.total_accepted) === null) continue;
                const result = { ...announced, ...pick(row, RESULT) };
                const rate = result.high_yield ?? result.high_discnt_rate;
                records.push({
                    key: `${row.cusip}:${row.auction_date}:result`,
                    class: 'treasury.auction.result',
                    at: row.auction_date,
                    title: `${name}: auction ${row.auction_date} held, ${result.high_yield != null ? 'high yield' : 'high rate'} ${rate}, bid-to-cover ${result.bid_to_cover_ratio}`,
                    about: `cusip:${row.cusip}`,
                    data: result,
                });
            }
        }
        return clocked(records);
    },
};
