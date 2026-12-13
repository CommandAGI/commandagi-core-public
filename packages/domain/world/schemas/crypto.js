/**
 * Classes of crypto assets and chains (docs/records.md § 2): a coin's market price as an aggregator reports it, a
 * chain's head block, a token's total supply read on chain, a stablecoin's circulating supply by chain as an
 * aggregator or its issuer reports it, the value locked in a protocol or a chain, and an issuer's reported reserves.
 *
 * Token amounts are in whole tokens (the base units over 10^decimals) as doubles. A double holds 15–17 significant
 * digits, so an amount of 10^10 tokens to 6 decimals is rounded: a record gives `quality.u` of such an amount as the
 * larger of half its printed last digit and half the double's last bit, and a chain's own integer is kept exactly in
 * `raw`.
 */
const id = (describe) => ({ type: 'string', u: 'exact', semantic: 'id', describe });
const tokens = (type, describe) => ({ type, unit: '{tokens}', semantic: 'quantity', u: 'published', describe });
const money = (type, describe) => ({ type, unit: 'money', semantic: 'money', u: 'published', describe });
const currency = { type: 'string', u: 'exact', semantic: 'currency', describe: 'ISO 4217 (USD)' };

export default {
    'crypto.price': {
        describe: "A coin's market price, market capitalisation and 24-hour volume as an aggregator reports them",
        subject: '`coingecko:<id>`',
        at: "the aggregator's last update of the coin",
        key: '<aggregator>:<id>:<at>',
        fields: {
            coin: id("the aggregator's coin id (bitcoin)"),
            symbol: { type: 'string', u: 'exact', semantic: 'code', describe: 'the ticker as the aggregator writes it, upper case' },
            name: { type: 'string', u: 'exact', semantic: 'text' },
            price: { type: 'number', unit: 'price', semantic: 'price', u: 'none-given', describe: "a volume-weighted price over the aggregator's venues; how it is made is the aggregator's" },
            marketCap: money('number?', 'price × circulating supply'),
            volume24h: money('number?', 'the volume traded in the last 24 hours'),
            change24h: { type: 'number?', unit: '%', semantic: 'ratio', u: 'published', describe: 'the price change over 24 hours, percent' },
            circulatingSupply: tokens('number?', "the aggregator's circulating supply"),
            currency,
        },
        quality: { clock: true },
    },
    'crypto.chain-head': {
        describe: "A chain's newest block (or slot) as one RPC node answered it",
        subject: '`chain:<chain>`',
        at: "the block's own timestamp (the chain's time, not the reader's)",
        key: '<chain>:<height>',
        fields: {
            chain: id('ethereum, solana'),
            height: { type: 'integer', u: 'exact', semantic: 'count', describe: "Ethereum: the block number; Solana: the slot" },
            hash: { type: 'string?', u: 'exact', semantic: 'id', describe: "the block's hash (Ethereum)" },
            baseFeeGwei: { type: 'number?', unit: '{gwei}', semantic: 'price', u: 'exact', describe: 'EIP-1559 base fee per gas, in gwei (10^9 wei)' },
            gasUsed: { type: 'integer?', semantic: 'count', u: 'exact' },
            gasLimit: { type: 'integer?', semantic: 'count', u: 'exact' },
            transactions: { type: 'integer?', semantic: 'count', u: 'exact', describe: "the block's transactions (Ethereum)" },
            transactionsTotal: { type: 'integer?', semantic: 'count', u: 'exact', describe: 'every transaction since genesis (Solana, getEpochInfo)' },
            blockHeight: { type: 'integer?', semantic: 'count', u: 'exact', describe: 'Solana: the block height (slots that made a block)' },
            epoch: { type: 'integer?', semantic: 'count', u: 'exact', describe: 'Solana: the epoch' },
            slotIndex: { type: 'integer?', semantic: 'count', u: 'exact', describe: 'Solana: the slot in its epoch' },
            node: { type: 'string', u: 'exact', semantic: 'url', describe: 'the RPC endpoint that answered (without a key)' },
        },
    },
    'crypto.token-supply': {
        describe: "A token's total supply read from its contract (ERC-20 totalSupply) or mint (SPL getTokenSupply) at one block",
        subject: '`token:<chain>:<contract or mint>`',
        at: 'the time of the block it was read at',
        key: '<chain>:<contract>:<height>',
        fields: {
            chain: id('ethereum, solana'),
            token: { type: 'string', u: 'exact', semantic: 'code', describe: 'the symbol (USDC)' },
            contract: id('the contract address in lower case, or the mint'),
            supply: tokens('number', 'raw / 10^decimals'),
            raw: { type: 'string', u: 'exact', semantic: 'quantity', describe: 'the supply in base units, the exact integer the chain holds' },
            decimals: { type: 'integer', u: 'exact', semantic: 'count' },
            height: { type: 'integer', u: 'exact', semantic: 'count', describe: 'the block number or slot it was read at' },
        },
    },
    'crypto.stablecoin-supply': {
        describe: "A stablecoin's circulating supply on one chain, or on all, on one day, as an aggregator counts it",
        subject: '`defillama:stablecoin:<id>`',
        at: "the day (UTC) the aggregator's figure is for",
        key: '<id>:<chain>:<day>:<circulating>',
        fields: {
            stablecoin: id("the aggregator's stablecoin id (1 USDT, 2 USDC)"),
            symbol: { type: 'string?', u: 'exact', semantic: 'code' },
            chain: id("the aggregator's chain name, or all"),
            date: { type: 'date', u: 'exact', semantic: 'time' },
            circulating: tokens('number', 'tokens in circulation (minted less unreleased and bridged away), in pegged units'),
            circulatingUsd: money('number?', 'the same, valued in US dollars at the day\'s price'),
            unreleased: tokens('number?', 'minted and not released by the issuer'),
            currency,
        },
    },
    'crypto.tvl': {
        describe: 'The value locked in a protocol or a chain, as an aggregator counts it',
        subject: '`defillama:protocol:<slug>` or `defillama:chain:<name>`',
        at: "a protocol: the time the aggregator served it (its answer's Date); a chain: the day (UTC) of the figure",
        key: '<kind>:<id>:<at>:<tvl>',
        fields: {
            kind: { type: ['protocol', 'chain'], u: 'exact' },
            id: id("the aggregator's slug or chain name"),
            tvl: money('number', 'total value locked'),
            currency,
        },
    },
    'crypto.issuer-supply': {
        describe: "A stablecoin's tokens on one chain, or on all, as its issuer reports them",
        subject: '`stablecoin:<symbol>`',
        at: "the time of the issuer's figures",
        key: '<issuer>:<token>:<chain>:<at>',
        fields: {
            issuer: id('tether, circle'),
            token: { type: 'string', u: 'exact', semantic: 'code', describe: 'the symbol in lower case (usdt, usdc)' },
            chain: id("the issuer's chain name (eth, tron, SOL …), or all"),
            issued: tokens('number', 'Tether: total tokens authorised on the chain; Circle: the amount on the chain'),
            authorizedNotIssued: tokens('number?', "Tether: authorised and held in Tether's treasury, not issued"),
            quarantined: tokens('number?', 'Tether: quarantined tokens'),
            burned: tokens('number?', 'Circle: burned on secondary markets'),
            circulating: tokens('number', 'issued less authorised-not-issued and quarantined (Tether); the amount (Circle)'),
        },
        quality: { assertion: 'reported' },
    },
    'crypto.reserves': {
        describe: "A stablecoin issuer's total assets, liabilities and equity as its transparency page reports them",
        subject: '`stablecoin:<symbol>`',
        at: "the time of the issuer's figures",
        key: '<issuer>:<token>:reserves:<at>',
        fields: {
            issuer: id('tether'),
            token: { type: 'string', u: 'exact', semantic: 'code' },
            assets: money('number', 'total assets'),
            liabilities: money('number', 'total liabilities (tokens issued)'),
            equity: money('number?', "shareholders' equity (assets less liabilities)"),
            currency,
        },
        quality: { assertion: 'reported' },
    },
};
