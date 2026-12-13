import { blocks, bodyOf, csvRows, tagText, clockOf } from './text.js';
import { zonedTime } from './legislatures.js';

const EASTERN = 'America/New_York';

/**
 * Nasdaq's halt codes (https://www.nasdaqtrader.com/Trader.aspx?id=TradeHaltCodes, read 2026-10-13); a code not here
 * keeps its code and no text.
 */
export const HALT_CODES = Object.freeze({
    T1: 'Halt - news pending', T2: 'Halt - news released', T3: 'News and resumption times', T5: 'Single stock trading pause in effect',
    T6: 'Halt - extraordinary market activity', T7: 'Single stock trading pause / quotation-only period', T8: 'Halt - exchange-traded fund (ETF)',
    T12: 'Halt - additional information requested by Nasdaq', H4: 'Halt - non-compliance', H9: 'Halt - not current',
    H10: 'Halt - SEC trading suspension', H11: 'Halt - regulatory concern', O1: 'Operations halt, contact market operations',
    IPO1: 'IPO issue not yet trading', IPOQ: 'IPO security released for quotation', IPOE: 'IPO security - positioning window extension',
    M1: 'Corporate action', M2: 'Quotation not available', LUDP: 'Volatility trading pause', LUDS: 'Volatility trading pause - straddle condition',
    MWC0: 'Market wide circuit breaker halt - carry over from previous day', MWC1: 'Market wide circuit breaker halt - level 1',
    MWC2: 'Market wide circuit breaker halt - level 2', MWC3: 'Market wide circuit breaker halt - level 3',
    MWCQ: 'Market wide circuit breaker resumption', R4: 'Qualifications issues reviewed/resolved; quotations/trading to resume',
    R9: 'Filing requirements satisfied/resolved; quotations/trading to resume', C3: 'Issuer news not forthcoming; quotations/trading to resume',
    C4: 'Qualifications halt ended; maintenance requirements met; resume', C9: 'Qualifications halt concluded; filings met; quotes/trades to resume',
    C11: 'Trade halt concluded by other regulatory authority; quotes/trades resume', D: 'Security deletion from Nasdaq / CQS',
});

/**
 * US trading halts, keyless. `nasdaq`: Nasdaq Trader's trade halts RSS, the halts of every US listing market that
 * Nasdaq publishes (asked at most once a minute, as Nasdaq asks). `nyse`: the NYSE's current halts CSV. Times are
 * Eastern; records hold UTC. A halt that resumes is a new record (its key holds the resumption).
 */
export default {
    id: 'trading-halts',
    describe: 'US trading halts and pauses with their reasons and resumption times: Nasdaq Trader halts RSS, NYSE current halts CSV; keyless',
    classes: ['market.halt'],
    terms: ({ venue } = {}) => [venue === 'nyse' ? 'nyse' : 'nasdaq-trader'],
    needs: [],
    optional: [],
    minEvery: '1m',
    params: { venue: ['nasdaq', 'nyse'] },
    requests({ venue }) {
        return venue === 'nyse'
            ? [{ url: 'https://www.nyse.com/api/trade-halts/current/download', headers: { accept: 'text/csv' } }]
            : [{ url: 'https://www.nasdaqtrader.com/rss.aspx?feed=tradehalts', headers: { accept: 'application/rss+xml, text/xml' } }];
    },
    parse({ venue }, responses) {
        const out = [];
        for (const response of responses) out.push(...(venue === 'nyse' ? nyse(bodyOf(response)) : nasdaq(bodyOf(response))));
        return out;
    },
};

/** MM/DD/YYYY and a time of day, Eastern, as UTC. */
const eastern = (mdy, time) => {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(mdy ?? '').trim());
    const t = String(time ?? '').trim();
    return m && /^\d{2}:\d{2}/.test(t) ? zonedTime(`${m[3]}-${m[1]}-${m[2]}T${t}`, EASTERN) : null;
};
const symbolOf = s => s.trim().replace(/[.\s]+/g, '-');

function halt({ feed, symbol, name, market, reason, text = null, haltAt, printed, resumeDate, quoteTime, tradeTime, pauseThreshold }) {
    const resumeTradeAt = resumeDate && tradeTime ? eastern(resumeDate, tradeTime) : null;
    const resumeQuoteAt = resumeDate && quoteTime ? eastern(resumeDate, quoteTime) : null;
    const reasonText = text ?? HALT_CODES[reason] ?? null;
    return {
        key: `${feed}:${symbol}:${haltAt}:${resumeTradeAt ?? 'halted'}`,
        class: 'market.halt',
        at: haltAt,
        title: `${symbol} halted ${haltAt} (${reasonText ?? reason ?? 'no reason given'})${resumeTradeAt ? `, trading resumed ${resumeTradeAt}` : ''}`,
        about: `ticker:${symbolOf(symbol)}`,
        data: { symbol, name: name || null, market: market || null, reason: reason || null, reasonText, haltAt, resumeQuoteAt, resumeTradeAt, pauseThreshold, feed },
        quality: { clock: clockOf(printed) },
    };
}

function nasdaq(xml) {
    const out = [];
    for (const item of blocks(xml, 'item')) {
        const get = tag => tagText(item, `ndaq:${tag}`) || null;
        const time = get('HaltTime');
        const haltAt = eastern(get('HaltDate'), time);
        const symbol = get('IssueSymbol');
        if (!haltAt || !symbol) continue;
        const threshold = Number(get('PauseThresholdPrice'));
        out.push(halt({
            feed: 'nasdaq', symbol, name: get('IssueName'), market: get('Market'), reason: get('ReasonCode'), haltAt, printed: time,
            resumeDate: get('ResumptionDate'), quoteTime: get('ResumptionQuoteTime'), tradeTime: get('ResumptionTradeTime'),
            pauseThreshold: get('PauseThresholdPrice') && Number.isFinite(threshold) ? threshold : null,
        }));
    }
    return out;
}

/** The NYSE's CSV wraps some names in three quotes (`"""Bakkt, Inc. …"""`): one pair of quotes is left after RFC 4180. */
const unquote = s => String(s ?? '').trim().replace(/^"(.*)"$/s, '$1');

function nyse(text) {
    const [head, ...rows] = csvRows(text);
    const col = name => head.indexOf(name);
    const [date, time, sym, name, exchange, reason, resumeDate, resumeTime] = ['Halt Date', 'Halt Time', 'Symbol', 'Name', 'Exchange', 'Reason', 'Resume Date', 'NYSE Resume Time'].map(col);
    if (date < 0 || time < 0 || sym < 0) throw new Error('trading-halts: the NYSE file has no Halt Date, Halt Time and Symbol columns');
    const out = [];
    for (const r of rows) {
        const haltAt = /^\d{4}-\d{2}-\d{2}$/.test(r[date] ?? '') ? zonedTime(`${r[date]}T${r[time]}`, EASTERN) : null;
        if (!haltAt || !r[sym]) continue;
        const resume = r[resumeDate] && /^\d{4}-\d{2}-\d{2}$/.test(r[resumeDate]) ? r[resumeDate].replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$2/$3/$1') : null;
        out.push(halt({
            feed: 'nyse', symbol: r[sym].trim(), name: unquote(r[name]), market: r[exchange] || null, reason: null, text: unquote(r[reason]) || null, haltAt, printed: r[time],
            resumeDate: resume, quoteTime: null, tradeTime: r[resumeTime] || null, pauseThreshold: null,
        }));
    }
    return out;
}
