import { daysBefore, json, num } from './text.js';
import { symbolIndex, symbolKey } from './symbols.js';

const API = 'https://api.finra.org/data/group/otcMarket/name/weeklySummary';
const KINDS = { ATS_W_SMBL: 'ats', OTC_W_SMBL: 'non-ats' };

/**
 * FINRA OTC Transparency (keyless; FINRA's API answers its public datasets without an account): the weekly volume of
 * each symbol traded on all ATSs together (`ATS_W_SMBL`) and over the counter outside ATSs (`OTC_W_SMBL`). FINRA
 * publishes NMS Tier 1 symbols two weeks after the week and the other tiers four weeks after, so a read with `since`
 * asks for the weeks from six weeks before it; a first read asks from `start`.
 *
 * The API filters only by a POST body, so the request carries `method` and `body` (docs/sources.md § finra-otc: the
 * ingest runtime must send them). Key `<type>:<week>:<symbol>:<shares>:<trades>`: a week FINRA updates is a new
 * record, with `quality.status` `revised` when FINRA's last update is after its first publication.
 */
export default {
    id: 'finra-otc',
    describe: 'FINRA OTC Transparency: weekly ATS and non-ATS volume per symbol (FINRA API, POST), keyless',
    terms: 'finra',
    classes: ['market.otc-volume'],
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { symbols: 'string[]', start: 'string' },
    requests({ symbols, start }, { since } = {}) {
        const from = since ? daysBefore(since, 42) : start;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from ?? '')) throw new Error('finra-otc: start is a date (YYYY-MM-DD)');
        const body = {
            limit: 5000,
            domainFilters: [
                { fieldName: 'issueSymbolIdentifier', values: symbols.map(s => s.toUpperCase().replace(/[-/]/g, '.')) },
                { fieldName: 'summaryTypeCode', values: Object.keys(KINDS) },
            ],
            dateRangeFilters: [{ fieldName: 'weekStartDate', startDate: from, endDate: '9999-12-31' }],
        };
        return [{ url: API, method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body) }];
    },
    parse({ symbols }, responses) {
        const wanted = symbolIndex(symbols);
        const records = [];
        for (const response of responses) {
            const rows = json(response);
            if (!Array.isArray(rows)) throw new Error(`finra-otc: ${rows?.message ?? 'not a list of rows'}`);
            const total = Number(response.headers?.['record-total']);
            if (Number.isFinite(total) && total > rows.length) throw new Error(`finra-otc: ${total} rows match and ${rows.length} came back; read fewer symbols or weeks`);
            for (const r of rows) {
                const kind = KINDS[r.summaryTypeCode], asked = wanted.get(symbolKey(r.issueSymbolIdentifier));
                const shares = num(r.totalWeeklyShareQuantity), trades = num(r.totalWeeklyTradeCount);
                if (!kind || !asked || !r.weekStartDate || shares === null) continue;
                const revised = r.lastUpdateDate && r.initialPublishedDate && r.lastUpdateDate > r.initialPublishedDate;
                records.push({
                    key: `${r.summaryTypeCode}:${r.weekStartDate}:${r.issueSymbolIdentifier}:${shares}:${trades}`,
                    class: 'market.otc-volume',
                    at: r.weekStartDate,
                    title: `${r.issueSymbolIdentifier} week of ${r.weekStartDate}: ${Math.round(shares)} shares ${kind === 'ats' ? 'on ATSs' : 'OTC outside ATSs'}`,
                    about: `ticker:${asked}`,
                    data: {
                        week: r.weekStartDate, symbol: r.issueSymbolIdentifier, name: r.issueName ?? null, venue: kind, tier: r.tierIdentifier ?? null,
                        shares, trades, notional: num(r.totalNotionalSum), lastReported: r.lastReportedDate ?? null,
                        published: r.initialPublishedDate ?? null, updated: r.lastUpdateDate ?? null,
                    },
                    ...(revised ? { quality: { status: 'revised' } } : {}),
                });
            }
        }
        return records;
    },
};
