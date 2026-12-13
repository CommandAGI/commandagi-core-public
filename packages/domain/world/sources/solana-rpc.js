import { amountsU, rpcRequest, rpcResults, unixTime } from './crypto.js';
import { secret } from './text.js';

const NODE = 'https://mainnet.helius-rpc.com/';
/** The SPL tokens a read may name, by symbol: their mints. */
export const SPL = Object.freeze({
    USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    USDT: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    PYUSD: '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo',
});
const FINALIZED = { commitment: 'finalized' };

function tokensOf(tokens) {
    const list = [...new Set((tokens ?? []).map(t => String(t).toUpperCase()))];
    for (const t of list) if (!SPL[t]) throw new Error(`solana-rpc: a token is one of ${Object.keys(SPL).join(', ')}, not ${JSON.stringify(t)}`);
    return list;
}

const keyed = (secrets, calls) => {
    const key = secret(secrets, 'helius.API_KEY', 'solana-rpc');
    return rpcRequest(`${NODE}?api-key=${encodeURIComponent(key)}`, calls, { shownUrl: NODE });
};

/** The slots a batch answered at: the epoch info's and each supply's context. */
function slotsOf(results, list) {
    const epoch = results.get(1);
    if (!epoch || !Number.isInteger(epoch.absoluteSlot)) throw new Error('solana-rpc: the node gave no epoch info');
    const supplies = list.map((t, i) => {
        const r = results.get(i + 2);
        if (!r?.value || typeof r.value.amount !== 'string' || !Number.isInteger(r.context?.slot)) throw new Error(`solana-rpc: no supply of ${t}`);
        return { token: t, slot: r.context.slot, value: r.value };
    });
    return { epoch, supplies, slots: [...new Set([epoch.absoluteSlot, ...supplies.map(s => s.slot)])].sort((a, b) => a - b) };
}

/**
 * Solana mainnet through Helius's JSON-RPC with the platform's key (docs/sources.md § solana-rpc). `requests` asks, in
 * one batch at finalized commitment, for the epoch info (the slot) and each named token's supply (`getTokenSupply`);
 * `more` asks `getBlockTime` of each slot those answered at, so `at` is the chain's own time. Records:
 * `crypto.chain-head` (key `solana:<slot>`) and `crypto.token-supply` (key `solana:<mint>:<slot>`). Helius's free
 * plan: 1M credits a month, 10 requests a second, 1 credit a call: a read of two tokens costs 4 credits.
 */
export default {
    id: 'solana-rpc',
    describe: 'Solana mainnet slot, epoch and SPL stablecoin supplies (Helius JSON-RPC); needs a Helius API key',
    classes: ['crypto.chain-head', 'crypto.token-supply'],
    terms: 'helius',
    needs: ['helius.API_KEY'],
    optional: [],
    minEvery: '5m',
    rate: { by: 'helius', limits: [{ per: '1s', max: 10 }] },
    params: { tokens: 'string[]?' },
    requests({ tokens }, { secrets } = {}) {
        const list = tokensOf(tokens);
        return [keyed(secrets, [['getEpochInfo', [FINALIZED]], ...list.map(t => ['getTokenSupply', [SPL[t], FINALIZED]])])];
    },
    more({ tokens }, responses, { secrets } = {}) {
        const [first] = responses;
        if (responses.length !== 1 || first.status < 200 || first.status > 299) return [];
        const list = tokensOf(tokens);
        const { slots } = slotsOf(rpcResults(first, 'solana-rpc'), list);
        return [keyed(secrets, slots.map(s => ['getBlockTime', [s]]))];
    },
    parse({ tokens }, responses) {
        const list = tokensOf(tokens);
        const [first, times] = responses;
        const { epoch, supplies, slots } = slotsOf(rpcResults(first, 'solana-rpc'), list);
        if (!times) throw new Error('solana-rpc: no block time answer');
        const timeAnswers = rpcResults(times, 'solana-rpc');
        const timeOf = slot => {
            const t = timeAnswers.get(slots.indexOf(slot) + 1);
            if (!Number.isInteger(t)) throw new Error(`solana-rpc: no block time of slot ${slot}`);
            return unixTime(t);
        };
        const slot = epoch.absoluteSlot;
        const records = [{
            key: `solana:${slot}`, class: 'crypto.chain-head', at: timeOf(slot), about: 'chain:solana',
            title: `Solana slot ${slot} (epoch ${epoch.epoch}, block height ${epoch.blockHeight})`,
            data: {
                chain: 'solana', height: slot, hash: null, baseFeeGwei: null, gasUsed: null, gasLimit: null,
                transactions: null, transactionsTotal: Number.isInteger(epoch.transactionCount) ? epoch.transactionCount : null,
                blockHeight: epoch.blockHeight ?? null, epoch: epoch.epoch ?? null, slotIndex: epoch.slotIndex ?? null, node: NODE,
            },
        }];
        for (const s of supplies) {
            const value = Number(s.value.uiAmountString ?? s.value.uiAmount);
            const mint = SPL[s.token];
            const u = amountsU({ supply: [value, { raw: s.value.amount }] });
            records.push({
                key: `solana:${mint}:${s.slot}`, class: 'crypto.token-supply', at: timeOf(s.slot), about: `token:solana:${mint}`,
                title: `${s.token} on Solana at slot ${s.slot}: ${value.toLocaleString('en-US', { maximumFractionDigits: 0 })}`,
                data: { chain: 'solana', token: s.token, contract: mint, supply: value, raw: s.value.amount, decimals: s.value.decimals, height: s.slot },
                ...(Object.keys(u).length ? { quality: { u } } : {}),
            });
        }
        // getBlockTime answers whole seconds (the validators' stake-weighted estimate).
        for (const r of records) r.quality = { ...r.quality, clock: { sd: 500 } };
        return records;
    },
};
