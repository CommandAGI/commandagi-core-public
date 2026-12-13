/**
 * The prediction markets' terms (docs/records.md § 5; adapters `kalshi` and `polymarket`; docs/statistics.md §
 * expectations), read 2026-11-04. Neither grants a right to pass the prices on, so every expected/ file is private.
 * Kalshi's agreement limits its API to a member's own trading and forbids storing what it gives for any other use, so
 * no read of it runs until Kalshi answers the letter.
 */
export default {
    kalshi: {
        holder: 'KalshiEx LLC (Kalshi)',
        attribution: 'Source: Kalshi',
        redistribute: 'no',
        commercial: 'no',
        automated: 'the API is documented for unauthenticated market data (docs.kalshi.com, "Quick Start: Market Data"), but the Developer Agreement limits it to a member\'s own trading and forbids storing its data for any other purpose and any benchmarking',
        thirdParty: "a market's rules name their own sources (the BLS, the Fed)",
        url: 'https://kalshi-public-docs.s3.amazonaws.com/Kalshi-Developer-Agreement.pdf',
        source: 'read 2026-11-04: Kalshi Developer Agreement v1.1 (the PDF the docs link, last modified 2023-11-09; kalshi.com/developer-agreement answered a browser check and was not read). § 3: "Use of Kalshi APIs is expressly limited to facilitating a members own trading on the Exchange; all other usages are disallowed"; § 3.1 forbids "Collecting, caching, aggregating, or storing data or content accessed via the API except for purposes of facilitating your own trading on Kalshi. You may not share such data or content with third parties in any manner without prior written authorization from Kalshi."; § 3.5 forbids access "for any other benchmarking or competitive purposes". § 4.1.1: "You must be a Member of Kalshi\'s Exchange". The two captures of the adapter\'s golden test were read once, by hand, on that day',
        reads: 'held',
        hold: 'the letter to Kalshi (consent-requests/kalshi.md, drafted 2026-11-04) says "Until you answer, we do not read the Kalshi API by automated means."',
    },
    polymarket: {
        holder: 'Adventure One QSS, Inc. (Polymarket)',
        attribution: 'Source: Polymarket',
        redistribute: 'no',
        commercial: 'ask',
        automated: 'the Gamma and CLOB APIs are Polymarket\'s documented market-data interfaces, with published per-endpoint limits (docs.polymarket.com/api-reference/rate-limits: Gamma /markets 300 requests a 10 s); the Terms forbid scraping the Site with robots, not its APIs',
        thirdParty: "a market's description (its resolution rule) is Polymarket's; the outcome is decided by UMA's optimistic oracle",
        url: 'https://polymarket.com/tos',
        source: 'read 2026-11-04 (Terms of Use, effective 2026-08-11): the licence is "a personal, limited, revocable, non-exclusive, non-sublicensable, non-transferable license to use, copy, and distribute in connection with such use the Site, any other Interface, and Features"; a user may not "Sell, resell, sublicense, redistribute, or otherwise commercially exploit the Data to any Capital Market Client or market data distributor", where the Data is what the Site or an API gives "whether in raw, derived, aggregated, or anonymized form", and a capital-markets entity may not use the Data at all. Nothing grants passing the prices on, so the values (and the Brier scores derived from them) are private',
    },
};
