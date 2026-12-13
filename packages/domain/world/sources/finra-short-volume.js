import { bodyOf, clocked, num } from './text.js';
import { OFF_EXCHANGE } from '../schemas/market.js';
import { symbolIndex, symbolKey } from './symbols.js';
import { nextSession, sessionOnOrAfter } from './sessions.js';

/**
 * The trade reporting facilities' files (FINRA Reg SHO daily short sale volume): `CNMS` is the consolidated NMS file,
 * the others are one facility each. The `Market` column names the facilities a consolidated row sums.
 */
export const FACILITIES = {
    CNMS: 'Consolidated NMS (all FINRA facilities)',
    FNSQ: 'Nasdaq TRF Carteret',
    FNQC: 'Nasdaq TRF Chicago',
    FNYX: 'NYSE TRF',
    FORF: 'OTC Reporting Facility',
    FNRA: 'Alternative Display Facility',
};
const MARKETS = { Q: 'FNSQ', B: 'FNQC', N: 'FNYX', O: 'FORF', D: 'FNRA' };
const CDN = 'https://cdn.finra.org/equity/regsho/daily';

/**
 * FINRA's daily short sale volume files (keyless, on FINRA's CDN): one file per session and facility, published in the
 * evening of the session. One session a read: the session after `since`, or the session on or after `start` when the
 * script has read nothing. A file not yet published answers HTTP 403, the read fails, and the next tick asks again.
 * Sessions come from `sessions.js`, so a holiday is never asked for.
 *
 * Volumes are shares as FINRA prints them (fractional shares since FINRA reports them). Short volume is the volume of
 * trades reported short to FINRA facilities only: it is not short interest, and it does not include exchange volume.
 */
export default {
    id: 'finra-short-volume',
    describe: 'FINRA Reg SHO daily short sale volume by symbol, per facility or consolidated (CDN files), keyless',
    terms: 'finra',
    classes: ['market.short-volume'],
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { symbols: 'string[]', start: 'string', facility: 'string?' },
    requests({ start, facility = 'CNMS' }, { since } = {}) {
        if (!Object.hasOwn(FACILITIES, facility)) throw new Error(`finra-short-volume: facility is one of ${Object.keys(FACILITIES).join(', ')}`);
        if (!since && !/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new Error('finra-short-volume: start is a date (YYYY-MM-DD)');
        const day = since ? nextSession(since) : sessionOnOrAfter(start);
        return [{ url: `${CDN}/${facility}shvol${day.replaceAll('-', '')}.txt`, headers: { accept: 'text/plain' } }];
    },
    parse({ symbols, facility = 'CNMS' }, responses) {
        const wanted = symbolIndex(symbols);
        const records = [];
        for (const response of responses) {
            const lines = bodyOf(response).split(/\r?\n/);
            if (!/^Date\|Symbol\|ShortVolume\|ShortExemptVolume\|TotalVolume\|Market$/.test(lines[0] ?? '')) throw new Error('finra-short-volume: not a short sale volume file');
            for (const line of lines.slice(1)) {
                const [d, symbol, short, exempt, total, markets] = line.split('|');
                const asked = markets ? wanted.get(symbolKey(symbol)) : null;
                if (!asked) continue;
                const date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
                const shortVolume = num(short), totalVolume = num(total);
                if (shortVolume === null || totalVolume === null) continue;
                records.push({
                    key: `${facility}:${date}:${symbol}:${short}:${total}`,
                    class: 'market.short-volume',
                    at: date,
                    title: `${symbol} ${date} short volume ${Math.round(shortVolume)} of ${Math.round(totalVolume)} (${facility})`,
                    about: `ticker:${asked}`,
                    data: { date, symbol, shortVolume, shortExemptVolume: num(exempt) ?? 0, totalVolume, facility, facilities: markets.split(',').map(m => MARKETS[m] ?? m) },
                    // The trades FINRA's facilities took (off exchange): a part of the consolidated volume, how large the file does not say.
                    quality: { coverage: OFF_EXCHANGE },
                });
            }
        }
        return clocked(records);
    },
};
