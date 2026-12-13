import { clocked, daysBefore, fnv32, json, num } from './text.js';

/**
 * The Socrata datasets of each report: [futures only, futures and options combined].
 * Read 2026-10-12 from https://publicreporting.cftc.gov (each answered rows of report week 40 of 2026).
 */
const DATASETS = {
    legacy: ['6dca-aqww', 'jun7-fc8e'],
    disaggregated: ['72hh-3qpy', 'kh3c-gbw2'],
    tff: ['gpe5-46if', 'yw9f-hn96'],
};

/**
 * Each report's trader categories: per side, the CFTC's field names of [positions, the week's change, traders]. The
 * CFTC's own misspellings (`noncomm_postions_spread_all`, `swap__positions_short_all`) are its column names.
 */
const CATEGORIES = {
    legacy: {
        noncommercial: {
            long: ['noncomm_positions_long_all', 'change_in_noncomm_long_all', 'traders_noncomm_long_all'],
            short: ['noncomm_positions_short_all', 'change_in_noncomm_short_all', 'traders_noncomm_short_all'],
            spread: ['noncomm_postions_spread_all', 'change_in_noncomm_spead_all', 'traders_noncomm_spread_all'],
        },
        commercial: {
            long: ['comm_positions_long_all', 'change_in_comm_long_all', 'traders_comm_long_all'],
            short: ['comm_positions_short_all', 'change_in_comm_short_all', 'traders_comm_short_all'],
        },
        nonreportable: {
            long: ['nonrept_positions_long_all', 'change_in_nonrept_long_all', null],
            short: ['nonrept_positions_short_all', 'change_in_nonrept_short_all', null],
        },
    },
    disaggregated: {
        producer: {
            long: ['prod_merc_positions_long', 'change_in_prod_merc_long', 'traders_prod_merc_long_all'],
            short: ['prod_merc_positions_short', 'change_in_prod_merc_short', 'traders_prod_merc_short_all'],
        },
        swapDealer: {
            long: ['swap_positions_long_all', 'change_in_swap_long_all', 'traders_swap_long_all'],
            short: ['swap__positions_short_all', 'change_in_swap_short_all', 'traders_swap_short_all'],
            spread: ['swap__positions_spread_all', 'change_in_swap_spread_all', 'traders_swap_spread_all'],
        },
        managedMoney: {
            long: ['m_money_positions_long_all', 'change_in_m_money_long_all', 'traders_m_money_long_all'],
            short: ['m_money_positions_short_all', 'change_in_m_money_short_all', 'traders_m_money_short_all'],
            spread: ['m_money_positions_spread', 'change_in_m_money_spread', 'traders_m_money_spread_all'],
        },
        otherReportable: {
            long: ['other_rept_positions_long', 'change_in_other_rept_long', 'traders_other_rept_long_all'],
            short: ['other_rept_positions_short', 'change_in_other_rept_short', 'traders_other_rept_short'],
            spread: ['other_rept_positions_spread', 'change_in_other_rept_spread', 'traders_other_rept_spread'],
        },
        nonreportable: {
            long: ['nonrept_positions_long_all', 'change_in_nonrept_long_all', null],
            short: ['nonrept_positions_short_all', 'change_in_nonrept_short_all', null],
        },
    },
    tff: {
        dealer: {
            long: ['dealer_positions_long_all', 'change_in_dealer_long_all', 'traders_dealer_long_all'],
            short: ['dealer_positions_short_all', 'change_in_dealer_short_all', 'traders_dealer_short_all'],
            spread: ['dealer_positions_spread_all', 'change_in_dealer_spread_all', 'traders_dealer_spread_all'],
        },
        assetManager: {
            long: ['asset_mgr_positions_long', 'change_in_asset_mgr_long', 'traders_asset_mgr_long_all'],
            short: ['asset_mgr_positions_short', 'change_in_asset_mgr_short', 'traders_asset_mgr_short_all'],
            spread: ['asset_mgr_positions_spread', 'change_in_asset_mgr_spread', 'traders_asset_mgr_spread'],
        },
        leveragedFunds: {
            long: ['lev_money_positions_long', 'change_in_lev_money_long', 'traders_lev_money_long_all'],
            short: ['lev_money_positions_short', 'change_in_lev_money_short', 'traders_lev_money_short_all'],
            spread: ['lev_money_positions_spread', 'change_in_lev_money_spread', 'traders_lev_money_spread'],
        },
        otherReportable: {
            long: ['other_rept_positions_long', 'change_in_other_rept_long', 'traders_other_rept_long_all'],
            short: ['other_rept_positions_short', 'change_in_other_rept_short', 'traders_other_rept_short'],
            spread: ['other_rept_positions_spread', 'change_in_other_rept_spread', 'traders_other_rept_spread'],
        },
        nonreportable: {
            long: ['nonrept_positions_long_all', 'change_in_nonrept_long_all', null],
            short: ['nonrept_positions_short_all', 'change_in_nonrept_short_all', null],
        },
    },
};

/**
 * CFTC Commitments of Traders (keyless; the CFTC's public reporting environment, a Socrata API) for one contract
 * market (`market`: the CFTC contract market code, e.g. `13874A` E-mini S&P 500, `067651` WTI crude, `088691` gold,
 * `043602` 10-year note) in one report: `legacy` (commercial, noncommercial), `disaggregated` (producer, swap dealer,
 * managed money, other; physical commodities) or `tff` (Traders in Financial Futures: dealer, asset manager,
 * leveraged funds, other). `combined` reads futures and options combined; else futures only.
 *
 * Positions are as of the report's Tuesday and published on the Friday after it. `at` is the Tuesday. With `since` the
 * read asks for the weeks from three weeks before it; without it, the last 520 weeks. Without a Socrata app token
 * (`socrata.APP_TOKEN`, free) the requests share a throttled pool per address; with one they are not throttled. Key
 * `<report>:<f|c>:<market>:<date>:<open interest>:<hash of the positions>`: a corrected week is a new record.
 */
export default {
    id: 'cftc-cot',
    describe: 'CFTC Commitments of Traders (legacy, disaggregated, TFF) for one contract market (Socrata), keyless',
    terms: 'cftc',
    classes: ['market.cot'],
    needs: [],
    optional: ['socrata.APP_TOKEN'],
    minEvery: '6h',
    params: { market: 'string', report: ['legacy', 'disaggregated', 'tff'], combined: 'boolean?' },
    requests({ market, report, combined = false }, { secrets, since } = {}) {
        if (!/^[0-9A-Z+]{4,8}$/.test(market)) throw new Error('cftc-cot: market is a CFTC contract market code (e.g. 13874A)');
        if (!Object.hasOwn(DATASETS, report)) throw new Error('cftc-cot: report is "legacy", "disaggregated" or "tff"');
        const where = `cftc_contract_market_code='${market}'${since ? ` AND report_date_as_yyyy_mm_dd>='${daysBefore(since, 21)}'` : ''}`;
        const query = new URLSearchParams({ $where: where, $order: 'report_date_as_yyyy_mm_dd DESC', $limit: since ? '10' : '520' });
        return [{ url: `https://publicreporting.cftc.gov/resource/${DATASETS[report][combined ? 1 : 0]}.json?${query}`, headers: { accept: 'application/json', ...(secrets?.['socrata.APP_TOKEN'] ? { 'x-app-token': secrets['socrata.APP_TOKEN'] } : {}) } }];
    },
    parse({ report, combined = false }, responses) {
        const categories = CATEGORIES[report];
        if (!categories) throw new Error('cftc-cot: report is "legacy", "disaggregated" or "tff"');
        const records = [];
        for (const response of responses) {
            const rows = json(response);
            if (!Array.isArray(rows)) throw new Error(`cftc-cot: ${rows?.message ?? 'not a list of rows'}`);
            for (const r of rows) {
                const date = String(r.report_date_as_yyyy_mm_dd ?? '').slice(0, 10), openInterest = num(r.open_interest_all);
                if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || openInterest === null || !r.cftc_contract_market_code) continue;
                const positions = {}, changes = {}, traders = {};
                for (const [category, sides] of Object.entries(categories)) {
                    positions[category] = {}; changes[category] = {}; traders[category] = {};
                    for (const [side, [p, c, t]] of Object.entries(sides)) {
                        positions[category][side] = num(r[p]);
                        changes[category][side] = num(r[c]);
                        if (t) traders[category][side] = num(r[t]);
                    }
                    if (!Object.keys(traders[category]).length) delete traders[category];
                }
                const market = r.cftc_contract_market_code;
                const [name, exchange] = String(r.market_and_exchange_names ?? '').split(' - ');
                const net = Object.entries(positions).map(([c, p]) => `${c} ${(p.long ?? 0) - (p.short ?? 0)}`).join(', ');
                records.push({
                    key: `${report}:${combined ? 'c' : 'f'}:${market}:${date}:${openInterest}:${fnv32(JSON.stringify(positions))}`,
                    class: 'market.cot',
                    at: date,
                    title: `${name} ${date} (${report}${combined ? ', with options' : ''}): open interest ${openInterest}; net ${net}`,
                    about: `cftc:${market}`,
                    data: {
                        report, combined, market, name: name ?? null, exchange: exchange ?? null, date, units: r.contract_units ?? null,
                        openInterest, openInterestChange: num(r.change_in_open_interest_all), tradersTotal: num(r.traders_tot_all),
                        positions, changes, traders,
                    },
                });
            }
        }
        return clocked(records);
    },
};
