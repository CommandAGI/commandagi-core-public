import { json, num, printedU, DAY_CLOCK, MONTHS, ymd } from './text.js';
import { xlsxRows } from './xlsx.js';

/**
 * What an exchange-traded fund holds, from its issuer's public daily file, keyless: one record per holding and day.
 * `ssga`: State Street's daily holdings workbook (.xlsx; SPY). `invesco`: Invesco's holdings JSON (QQQ). Every
 * issuer's terms forbid this use (docs/providers/market-structure.md): the monitors keep these sources commented out.
 */
export default {
    id: 'etf-holdings',
    describe: "An ETF's holdings from its issuer's daily file: State Street (xlsx) or Invesco (JSON), keyless",
    classes: ['market.etf-holding'],
    terms: ({ issuer } = {}) => [`etf-${issuer ?? 'unread'}`],
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { issuer: ['ssga', 'invesco'], ticker: 'string' },
    requests({ issuer, ticker }) {
        const t = ticker.toLowerCase();
        return issuer === 'ssga'
            ? [{ url: `https://www.ssga.com/library-content/products/fund-data/etfs/us/holdings-daily-us-en-${encodeURIComponent(t)}.xlsx`, headers: {}, as: 'bytes' }]
            : [{ url: `https://dng-api.invesco.com/cache/v1/accounts/en_US/shareclasses/${encodeURIComponent(ticker.toUpperCase())}/holdings/fund?idType=ticker&interval=monthly&productType=ETF`, headers: { accept: 'application/json' } }];
    },
    async parse({ issuer, ticker }, responses) {
        const etf = ticker.toUpperCase();
        const out = [];
        for (const response of responses) {
            if (response.status != null && (response.status < 200 || response.status > 299)) throw new Error(`etf-holdings: ${etf} answered HTTP ${response.status}`);
            out.push(...(issuer === 'ssga' ? await ssga(etf, response) : invesco(etf, response)));
        }
        return out;
    },
};

function holding(etf, asOf, h) {
    return {
        key: `${etf}:${asOf}:${h.identifier ?? h.ticker ?? h.name}:${h.shares}`,
        class: 'market.etf-holding',
        at: asOf,
        title: `${etf} ${asOf}: ${h.name}${h.ticker ? ` (${h.ticker})` : ''} ${h.printedWeight}%`,
        about: `ticker:${etf}`,
        data: { etf, asOf, name: h.name, ticker: h.ticker, identifier: h.identifier, sedol: h.sedol ?? null, weight: h.weight, shares: h.shares, sector: h.sector, currency: h.currency },
        quality: { u: printedU({ weight: h.printedWeight }), clock: DAY_CLOCK },
    };
}

const nothing = v => (v == null || v === '' || v === '-' ? null : String(v).trim());

/** "As of 09-Oct-2026" → 2026-10-09. */
function ssgaDate(text) {
    const m = /(\d{1,2})-([A-Za-z]{3})-(\d{4})/.exec(text ?? '');
    const month = m ? MONTHS.findIndex(name => name.startsWith(m[2])) + 1 : 0;
    return month ? ymd(m[3], month, Number(m[1])) : null;
}

async function ssga(etf, response) {
    if (!(response.bytes instanceof Uint8Array)) throw new Error('etf-holdings: the SSGA workbook needs its bytes (the request asks as: "bytes")');
    const rows = await xlsxRows(response.bytes);
    const asOf = ssgaDate(rows.find(r => r[0] === 'Holdings:')?.[1]);
    const head = rows.findIndex(r => r[0] === 'Name' && r.includes('Weight'));
    if (!asOf || head < 0) throw new Error(`etf-holdings: ${etf}'s workbook has no "Holdings: As of" line or no header row`);
    const col = name => rows[head].indexOf(name);
    const [name, tick, id, sedol, weight, sector, shares, currency] = ['Name', 'Ticker', 'Identifier', 'SEDOL', 'Weight', 'Sector', 'Shares Held', 'Local Currency'].map(col);
    const out = [];
    for (const r of rows.slice(head + 1)) {
        const w = num(r[weight]), s = num(r[shares]);
        // The holdings end where the notes begin: a row without a weight.
        if (w === null || !r[name]) break;
        out.push(holding(etf, asOf, {
            name: r[name].replace(/\s+/g, ' ').trim(), ticker: nothing(r[tick]), identifier: nothing(r[id]), sedol: nothing(r[sedol]),
            weight: w, printedWeight: r[weight], shares: s, sector: nothing(r[sector]), currency: nothing(r[currency]),
        }));
    }
    return out;
}

function invesco(etf, response) {
    const body = json(response);
    const asOf = body.effectiveBusinessDate ?? body.effectiveDate;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf ?? '')) throw new Error(`etf-holdings: ${etf}'s answer has no effective date`);
    return (body.holdings ?? []).filter(h => Number.isFinite(h.percentageOfTotalNetAssets)).map(h => holding(etf, asOf, {
        name: h.issuerName, ticker: nothing(h.ticker), identifier: nothing(h.cusip), weight: h.percentageOfTotalNetAssets, printedWeight: String(h.percentageOfTotalNetAssets),
        shares: Number.isFinite(h.units) ? h.units : null, printedShares: String(h.units), sector: nothing(h.sectorName), currency: nothing(h.currency),
    }));
}
