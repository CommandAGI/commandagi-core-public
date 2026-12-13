/**
 * The terms of the crypto sources' owners (docs/records.md § 5; docs/providers/crypto.md). Each was read on
 * 2026-10-13. CoinGecko's API terms forbid storing its data and DefiLlama's forbid commercial use and republishing
 * without consent: their adapters are written and every script keeps their sources commented out with the clause.
 * Chain state read through an RPC node (a block, a supply) is the chain's, not the node operator's.
 */
export default {
    coingecko: {
        holder: 'Gecko Labs Pte. Ltd. (CoinGecko)',
        attribution: 'Powered by CoinGecko',
        redistribute: 'no',
        commercial: 'ask',
        url: 'https://www.coingecko.com/en/api_terms',
        source: 'read 2026-10-13 (API terms, latest version 5 Sept 2025), § 6.2: "Except as expressly permitted hereunder this API Terms, you are not allowed to duplicate, reproduce, copy, store, derive from or translate any Data"; § 6.1: "We do not encourage caching or storage of Data. However, if you must cache or store Data: … You should refresh the cache at least every 24 hours"; § 4.1.6 forbids to "re-distribute or syndicate access to the CoinGecko API"; attribution "Powered by CoinGecko".',
    },
    publicnode: {
        holder: 'Allnodes Inc. (PublicNode), for the chain state it relays',
        attribution: 'Source: Ethereum mainnet, read through PublicNode',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: 'blocks and contract state are public chain data; the terms restrict copying "any part of the Service", not the chain',
        url: 'https://www.publicnode.com/terms',
        source: 'read 2026-10-13 (no date on the page): the Service "allows you to connect to blockchains through RPC"; forbidden: "data mining, robots, scraping" of the Service, "commercial solicitation", proxies to evade blocks. No rate limit is published.',
    },
    helius: {
        holder: 'Helius Labs, for the chain state it relays',
        attribution: 'Source: Solana mainnet, read through Helius',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: 'slots and token supplies are public chain data; the terms restrict reselling the Services, not the data',
        url: 'https://www.helius.dev/terms-of-service',
        source: 'read 2026-10-13 (last updated 2026-09-28): use is "limited to Customer’s business purposes" (§ 3.1); no clause on data the Services return. Free plan: 1M credits a month, 10 RPC requests a second, 1 credit an RPC call (https://www.helius.dev/pricing).',
    },
    defillama: {
        holder: 'DefiLlama',
        attribution: 'Source: DefiLlama',
        redistribute: 'no',
        commercial: 'no',
        url: 'https://defillama.com/terms',
        source: 'read 2026-10-13 (effective 24 June 2025), clause 8: you may not "copy, scrape, harvest or otherwise exploit the Content & Data for commercial purposes without prior written consent", "republish the data in any form without permission", "use robots, spiders or other automated means to access the Site for any purpose"; programmatic access only through "our official public API".',
    },
    tether: {
        holder: 'Tether Operations, S.A. de C.V.',
        attribution: 'Source: Tether transparency (tether.to)',
        redistribute: 'no',
        commercial: 'ask',
        thirdParty: 'the figures are the issuer\'s own report, not an attestation',
        url: 'https://tether.to/en/legal/',
        source: 'read 2026-10-13 (Token Terms of Sale and Service, last updated 2026-02-26; they cover tether.to and app.tether.to): no clause on automated access; § 10.6: you will not "copy, modify, republish, distribute, or make derivative works" of the Site, nor "commercially exploit" it.',
    },
    circle: {
        holder: 'Circle Internet Financial',
        attribution: 'Source: Circle',
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: 'the figures are the issuer\'s own report, not an attestation',
        url: 'https://console.circle.com/legal/developer-terms',
        source: 'read 2026-10-13 (Developer Terms, last updated 2026-09-16): "some Services or Developer Tools may be accessed without a Circle Developer Account"; use "for business purposes only"; § 2 forbids to "redistribute or syndicate access to the Developer Tools or Services"; no clause on the data they return. circle.com has no site terms page.',
    },
};
