import { amountU } from './crypto.js';
import { clockOf, json } from './text.js';

/**
 * Circle's public stablecoin supply (docs/sources.md § circle-supply): `api.circle.com/v1/stablecoins`, keyless.
 * Per token (USDC, EURC) and chain: the amount on the chain and the amount burned on secondary markets, each with its
 * own update time; and the token's total, at the newest of its chains' times. Key
 * `circle:<token>:<chain>:<update time>`. These are the issuer's own figures, not an auditor's attestation.
 */
export default {
    id: 'circle-supply',
    describe: "Circle's stablecoin supply (USDC, EURC) per chain and in total (api.circle.com/v1/stablecoins); keyless",
    classes: ['crypto.issuer-supply'],
    terms: 'circle',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { tokens: 'string[]?' },
    requests() {
        return [{ url: 'https://api.circle.com/v1/stablecoins', headers: { accept: 'application/json' } }];
    },
    parse({ tokens }, responses) {
        const body = json(responses[0]);
        if (!Array.isArray(body?.data)) throw new Error('circle-supply: no stablecoins');
        const wanted = tokens ? new Set(tokens.map(t => t.toLowerCase())) : null;
        const records = [];
        for (const coin of body.data) {
            const token = String(coin.symbol ?? '').toLowerCase();
            if (!token || (wanted && !wanted.has(token))) continue;
            const about = `stablecoin:${token}`;
            const item = (chain, amount, burned, at) => {
                const issued = Number(amount), gone = burned == null ? null : Number(burned);
                if (!Number.isFinite(issued)) throw new Error(`circle-supply: the amount of ${token} on ${chain} is not a number`);
                const u = {};
                const hi = amountU(issued, { printed: amount });
                if (hi) u.issued = u.circulating = hi;
                const hb = gone ? amountU(gone, { printed: burned }) : null;
                if (hb) u.burned = hb;
                return {
                    key: `circle:${token}:${chain}:${at}`, class: 'crypto.issuer-supply', at, about,
                    title: `${token.toUpperCase()} on ${chain} (Circle, ${at.slice(0, 10)}): ${Math.round(issued).toLocaleString('en-US')}`,
                    data: { issuer: 'circle', token, chain, issued, authorizedNotIssued: null, quarantined: null, burned: gone, circulating: issued },
                    quality: { ...(Object.keys(u).length ? { u } : {}), clock: clockOf(at) },
                };
            };
            const chains = Array.isArray(coin.chains) ? coin.chains.filter(c => c?.chain && c.updateDate) : [];
            for (const c of chains) records.push(item(c.chain, c.amount, c.secondaryMarketBurnedAmount, c.updateDate));
            const newest = chains.map(c => c.updateDate).sort().at(-1);
            if (newest && coin.totalAmount != null) records.push(item('all', coin.totalAmount, coin.totalSecondaryMarketBurnedAmount, newest));
        }
        return records;
    },
};
