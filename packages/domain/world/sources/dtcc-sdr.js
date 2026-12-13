import { clockOf, json, num, withQuality } from './text.js';
import { SDR_TICKER } from '../schemas/market.js';

/** DTCC's asset class names in the ticker's path (checked 2026-10-12; others answer error 1012). */
const ASSETS = ['RATES', 'CREDITS', 'EQUITY', 'FOREIGNEXCHANGE', 'COMMODITIES'];

/** A notional as DTCC disseminates it: "6,000,000", or "981,859,959+" when it is capped (the true size is larger). */
function notional(text, currency) {
    if (text == null || text === '') return null;
    const capped = String(text).trim().endsWith('+');
    const amount = num(String(text).replace('+', ''));
    return amount === null ? null : { amount, capped, currency: currency ?? null };
}
const bool = v => (v == null || v === '' ? null : String(v).toUpperCase() === 'TRUE' || String(v).toUpperCase() === 'Y');

/**
 * DTCC's swap data repository, public price dissemination for the CFTC (keyless): the ticker of one asset class
 * (`asset`), the last 100 disseminated transactions (new trades, modifications, corrections, terminations, errors).
 * The ticker is a window, not the day: a busy asset class disseminates more than 100 transactions between two reads,
 * and those between are not read. The whole day is DTCC's cumulative slice file (a zip of a CSV; the bulk loader's
 * job, docs/sources.md § dtcc-sdr).
 *
 * Key the dissemination identifier. A correction or a termination is its own record and names the transaction it
 * changes (`original`). `at` is the event time when DTCC gives it, else the execution time. A notional above the
 * CFTC's cap is disseminated as the cap with "+": `capped` says so.
 */
export default {
    id: 'dtcc-sdr',
    describe: 'DTCC public price dissemination (CFTC swaps): the last 100 transactions of one asset class; keyless',
    terms: 'dtcc',
    classes: ['market.swap-trade'],
    needs: [],
    optional: [],
    minEvery: '5m',
    params: { asset: ASSETS },
    requests({ asset }) {
        if (!ASSETS.includes(asset)) throw new Error(`dtcc-sdr: asset is one of ${ASSETS.join(', ')}`);
        return [{ url: `https://pddata.dtcc.com/ppd/api/ticker/CFTC/${asset}`, headers: { accept: 'application/json' } }];
    },
    parse({ asset }, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.tradeList)) throw new Error(`dtcc-sdr: ${body.errorList?.map(e => e.errorMessage).join('; ') || 'no tradeList in the answer'}`);
            for (const t of body.tradeList) {
                const at = t.eventTimestamp || t.executionTimestamp;
                if (!t.disseminationIdentifier || !at) continue;
                const n1 = notional(t.notionalAmountLeg1, t.notionalCurrencyLeg1), n2 = notional(t.notionalAmountLeg2, t.notionalCurrencyLeg2);
                const product = t.uniqueProductIdentifierShortName || t.productName || null;
                records.push({
                    key: String(t.disseminationIdentifier),
                    class: 'market.swap-trade',
                    at: new Date(at).toISOString(),
                    title: `${t.actionType} ${product ?? asset}${t.uniqueProductIdentifierUnderlierName && t.uniqueProductIdentifierUnderlierName !== 'N/A' ? ` on ${t.uniqueProductIdentifierUnderlierName}` : ''}${n1 ? `, ${n1.amount}${n1.capped ? '+' : ''} ${n1.currency ?? ''}` : ''}`.trim(),
                    about: `upi:${t.uniqueProductIdentifier || 'unknown'}`,
                    data: {
                        id: String(t.disseminationIdentifier), original: t.originalDisseminationIdentifier ?? null,
                        action: t.actionType, event: t.eventType ?? null, assetClass: t.assetClass ?? null,
                        upi: t.uniqueProductIdentifier || null, product, underlier: t.uniqueProductIdentifierUnderlierName || null,
                        executed: t.executionTimestamp ?? null, effective: t.effectiveDate ?? null, expiration: t.expirationDate ?? null,
                        platform: t.platformIdentifier || null, cleared: t.cleared === 'Y' ? true : t.cleared === 'N' ? false : null,
                        block: bool(t.blocktradeElectionIndicator), largeNotional: bool(t.largeNotionalOfffacilitySwapElectionIndicator),
                        package: bool(t.packageIndicator), notional1: n1, notional2: n2,
                        fixedRate1: num(t.fixedRateLeg1), fixedRate2: num(t.fixedRateLeg2), spread1: num(t.spreadLeg1), spread2: num(t.spreadLeg2),
                        price: num(t.price), priceNotation: t.priceNotation ?? null, priceCurrency: t.priceCurrency ?? null,
                        optionType: t.optionType ?? null, strike: num(t.strikePrice), premium: num(t.optionPremiumAmount), premiumCurrency: t.optionPremiumCurrency || null,
                        disseminated: t.disseminationTimestamp ?? null,
                    },
                    // A capped notional is larger than the cap by an amount nobody published.
                    ...withQuality({ coverage: SDR_TICKER, clock: clockOf(at), u: { ...(n1?.capped ? { notional1: 'unknown' } : {}), ...(n2?.capped ? { notional2: 'unknown' } : {}) } }),
                });
            }
        }
        return records;
    },
};
