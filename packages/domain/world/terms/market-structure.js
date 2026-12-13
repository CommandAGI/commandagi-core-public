/**
 * The terms of market-structure data (docs/records.md § 5; adapters `trading-halts`, `etf-holdings`;
 * docs/providers/market-structure.md quotes each clause, read 2026-10-13).
 */
export default {
    'nasdaq-trader': {
        holder: 'Nasdaq, Inc. (NasdaqTrader.com)',
        attribution: 'Source: NasdaqTrader.com',
        // The feed is offered free "to your desktop or other applications", at most one query a minute; the site's terms
        // forbid distributing or storing its content for later use without Nasdaq's written consent.
        redistribute: 'no',
        commercial: 'ask',
        thirdParty: null,
        url: 'https://www.nasdaqtrader.com/Trader.aspx?id=CopyDisclaimMain',
    },
    nyse: {
        holder: 'Intercontinental Exchange, Inc. (NYSE)',
        attribution: 'Source: NYSE',
        // ICE's terms of use forbid data mining, robots and systematic retrieval into databases (read 2026-10-13).
        redistribute: 'no',
        commercial: 'no',
        thirdParty: null,
        url: 'https://www.ice.com/privacy-security-center/terms-of-use',
    
        reads: 'held',
        hold: 'the letter to ICE (consent-requests/ice-nyse.md, sent 2026-10-15) says "Until you answer, we do not read the file."',
    },
    'etf-ssga': {
        holder: 'State Street Investment Management (SSGA)',
        attribution: 'Source: State Street Investment Management',
        // "You may not copy, reproduce, duplicate, modify, adopt or lend, sell, disseminate or otherwise transfer …" (read 2026-10-13).
        redistribute: 'no',
        commercial: 'no',
        thirdParty: null,
        url: 'https://www.ssga.com/us/en/footer/terms-and-conditions',
    
        reads: 'held',
        hold: 'the letter to State Street (consent-requests/state-street.md, sent 2026-10-15) says "Until you answer, we do not read the workbook."',
    },
    'etf-invesco': {
        holder: 'Invesco Ltd.',
        attribution: 'Source: Invesco',
        // Its terms forbid "data mining, robots, or similar data gathering and extraction tools" (read 2026-10-13).
        redistribute: 'no',
        commercial: 'no',
        thirdParty: null,
        url: 'https://www.invesco.com/us/en/resources/terms-of-use.html',
    
        reads: 'held',
        hold: 'the letter to Invesco (consent-requests/invesco.md, sent 2026-10-15) says "Until you answer, we do not read the holdings."',
    },
};
