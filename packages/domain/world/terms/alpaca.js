/** Alpaca's market data terms (docs/records.md § 5; adapter `alpaca-data`). Checked 2026-10-12 (docs/providers/alpaca.md). */
export default {
    alpaca: {
        holder: 'Alpaca, and IEX and Benzinga whose data it carries',
        attribution: 'Market data: Alpaca (IEX); news: Benzinga via Alpaca',
        // What we read grants no redistribution of the free plan's data to third parties (unconfirmed).
        redistribute: 'no',
        commercial: 'ask',
        thirdParty: "IEX's and Benzinga's own terms apply to their data.",
        url: 'https://docs.alpaca.markets/docs/about-market-data-api',
    },
};
