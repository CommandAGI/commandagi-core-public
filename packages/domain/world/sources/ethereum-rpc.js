import { amountOf, amountsU, rpcRequest, rpcResults, unixTime } from './crypto.js';

const NODE = 'https://ethereum-rpc.publicnode.com';
/** The tokens a read may name, by symbol: their contracts (checksummed as published) and decimals, so a read needs no decimals() call. */
export const ERC20 = Object.freeze({
    USDC: { contract: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', decimals: 6 },
    USDT: { contract: '0xdac17f958d2ee523a2206206994597c13d831ec7', decimals: 6 },
    DAI: { contract: '0x6b175474e89094c44da98b954eedeac495271d0f', decimals: 18 },
    PYUSD: { contract: '0x6c3ea9036406852006290770bedfcaba0e23a0e8', decimals: 6 },
});
const TOTAL_SUPPLY = '0x18160ddd';

function tokensOf(tokens) {
    const list = [...new Set((tokens ?? []).map(t => String(t).toUpperCase()))];
    for (const t of list) if (!ERC20[t]) throw new Error(`ethereum-rpc: a token is one of ${Object.keys(ERC20).join(', ')}, not ${JSON.stringify(t)}`);
    return list;
}

/**
 * Ethereum mainnet through PublicNode's keyless JSON-RPC (docs/sources.md § ethereum-rpc). `requests` asks for the
 * newest block (`eth_getBlockByNumber latest`); `more` reads `totalSupply()` of each named token AT THAT BLOCK, so the
 * supplies and the head are one state of the chain. Records: `crypto.chain-head` (key `ethereum:<number>`) and one
 * `crypto.token-supply` per token (key `ethereum:<contract>:<number>`); `at` is the block's own timestamp.
 */
export default {
    id: 'ethereum-rpc',
    describe: 'Ethereum mainnet head block, base fee and ERC-20 stablecoin total supplies at that block (PublicNode JSON-RPC); keyless',
    classes: ['crypto.chain-head', 'crypto.token-supply'],
    terms: 'publicnode',
    needs: [],
    optional: [],
    minEvery: '5m',
    params: { tokens: 'string[]?' },
    requests({ tokens }) {
        tokensOf(tokens);
        return [rpcRequest(NODE, [['eth_getBlockByNumber', ['latest', false]]])];
    },
    more({ tokens }, responses) {
        const list = tokensOf(tokens);
        // The first answer is the head; a round after it names nothing (the supplies are asked once).
        const [head] = responses;
        if (!list.length || responses.length !== 1 || head.status < 200 || head.status > 299) return [];
        const block = rpcResults(head, 'ethereum-rpc').get(1);
        if (!block?.number) return [];
        return [rpcRequest(NODE, list.map(t => ['eth_call', [{ to: ERC20[t].contract, data: TOTAL_SUPPLY }, block.number]]))];
    },
    parse({ tokens }, responses) {
        const list = tokensOf(tokens);
        const [head, supplies] = responses;
        const block = rpcResults(head, 'ethereum-rpc').get(1);
        if (!block?.number || !block.timestamp) throw new Error('ethereum-rpc: the node gave no block');
        const height = Number(BigInt(block.number)), at = unixTime(BigInt(block.timestamp));
        const baseFeeGwei = block.baseFeePerGas ? Number(BigInt(block.baseFeePerGas)) / 1e9 : null;
        const records = [{
            key: `ethereum:${height}`, class: 'crypto.chain-head', at, about: 'chain:ethereum',
            title: `Ethereum block ${height}${baseFeeGwei === null ? '' : `: base fee ${baseFeeGwei.toFixed(3)} gwei`}`,
            data: {
                chain: 'ethereum', height, hash: block.hash ?? null, baseFeeGwei, gasUsed: block.gasUsed ? Number(BigInt(block.gasUsed)) : null,
                gasLimit: block.gasLimit ? Number(BigInt(block.gasLimit)) : null, transactions: Array.isArray(block.transactions) ? block.transactions.length : null, transactionsTotal: null,
                blockHeight: null, epoch: null, slotIndex: null, node: NODE,
            },
        }];
        if (list.length) {
            if (!supplies) throw new Error('ethereum-rpc: no supply answer');
            const results = rpcResults(supplies, 'ethereum-rpc');
            list.forEach((t, i) => {
                const raw = results.get(i + 1);
                if (typeof raw !== 'string' || !/^0x[0-9a-f]+$/i.test(raw)) throw new Error(`ethereum-rpc: totalSupply of ${t} is not a number`);
                const { contract, decimals } = ERC20[t];
                const { value, raw: exact } = amountOf(raw, decimals);
                const u = amountsU({ supply: [value, { raw: exact }] });
                records.push({
                    key: `ethereum:${contract}:${height}`, class: 'crypto.token-supply', at, about: `token:ethereum:${contract}`,
                    title: `${t} on Ethereum at block ${height}: ${value.toLocaleString('en-US', { maximumFractionDigits: 0 })}`,
                    data: { chain: 'ethereum', token: t, contract, supply: value, raw: exact, decimals, height },
                    ...(Object.keys(u).length ? { quality: { u } } : {}),
                });
            });
        }
        // A block's timestamp is whole seconds.
        for (const r of records) r.quality = { ...r.quality, clock: { sd: 500 } };
        return records;
    },
};
