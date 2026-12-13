import { clip, clocked, json } from './text.js';

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * CoinGecko's public API, keyless (docs/sources.md § coingecko): `/api/v3/coins/markets` for named coins, one
 * `crypto.price` record each, `at` CoinGecko's `last_updated` of the coin. Key `coingecko:<id>:<last_updated>`: a
 * read that finds the same update adds nothing. CoinGecko's API terms forbid storing its data (§ 6.2): every script
 * keeps this source commented out (terms/crypto.js).
 */
export default {
    id: 'coingecko',
    describe: 'CoinGecko public API: market price, capitalisation and 24-hour volume of named coins; keyless',
    classes: ['crypto.price'],
    terms: 'coingecko',
    needs: [],
    optional: [],
    minEvery: '5m',
    // No `rate`: keyless reads are "IP-based rate limiting — shared across all users on the same IP", with no number
    // published (docs.coingecko.com, read 2026-10-13); the Demo plan's key allows 100 a minute.
    params: { ids: 'string[]', vsCurrency: 'string?' },
    requests({ ids, vsCurrency }) {
        for (const id of ids) if (!ID.test(id)) throw new Error(`coingecko: ${JSON.stringify(id)} is not a CoinGecko id`);
        if (ids.length > 250) throw new Error('coingecko: at most 250 ids a read');
        const vs = (vsCurrency ?? 'usd').toLowerCase();
        if (!/^[a-z]{3,5}$/.test(vs)) throw new Error(`coingecko: ${JSON.stringify(vsCurrency)} is not a currency`);
        const query = new URLSearchParams({ vs_currency: vs, ids: ids.join(','), per_page: String(ids.length), page: '1' });
        return [{ url: `https://api.coingecko.com/api/v3/coins/markets?${query}`, headers: { accept: 'application/json' } }];
    },
    parse({ vsCurrency }, responses) {
        const currency = (vsCurrency ?? 'usd').toUpperCase();
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body)) throw new Error(`coingecko: ${clip(body?.status?.error_message ?? body?.error ?? 'not a list', 200)}`);
            for (const c of body) {
                if (!c?.id || typeof c.current_price !== 'number' || !c.last_updated) continue;
                const symbol = String(c.symbol ?? '').toUpperCase();
                records.push({
                    key: `coingecko:${c.id}:${c.last_updated}`,
                    class: 'crypto.price',
                    at: c.last_updated,
                    title: `${c.name ?? c.id} (${symbol}): ${c.current_price} ${currency}`,
                    about: `coingecko:${c.id}`,
                    data: {
                        coin: c.id, symbol, name: c.name ?? c.id, price: c.current_price, marketCap: c.market_cap ?? null, volume24h: c.total_volume ?? null,
                        change24h: c.price_change_percentage_24h ?? null, circulatingSupply: c.circulating_supply ?? null, currency,
                    },
                });
            }
        }
        return clocked(records);
    },
};
