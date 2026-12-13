import { clocked, daysBefore, json, num, printedU, withQuality } from './text.js';

const API = 'https://markets.newyorkfed.org/api';
const RATES = new Set(['SOFR', 'EFFR', 'OBFR', 'TGCR', 'BGCR']);
/** Rows of a primary dealer series kept a read: the API answers the whole series (weekly since 2013). */
const PD_ROWS = 52;
/**
 * The rounding the New York Fed publishes (docs/records.md § 3.2): the reference rates and their percentiles to the
 * basis point, volumes to the billion, the SOFR averages to five decimals and the SOFR index to eight. The API's JSON
 * numbers lose a last zero (4.00), so the published rounding is written here, not read from the digits.
 */
const RATE_U = { half: 0.005 }, VOLUME_U = { half: 0.5 }, AVERAGE_U = { half: 0.000005 }, INDEX_U = { half: 0.000000005 };

/**
 * The New York Fed's Markets Data API (keyless), one `kind` a script:
 * - `rates`: the reference rates SOFR, EFFR, OBFR, TGCR and BGCR (rate, percentiles, volume; EFFR with the target
 *   range) and the SOFR averages and index. Without `since` the latest of each; with it the days from ten days before
 *   it. A rate the Fed revises (`revisionIndicator` "Y") is a new record with `quality.status` `revised`.
 * - `repo`: the last 20 repo and reverse repo operations (the standing repo facility and the ON RRP), with each
 *   security type's amounts and rates.
 * - `seclending`: the last 20 securities lending operations (par submitted and accepted).
 * - `pd`: one primary dealer statistics series (`series`: its key id, e.g. `PDPOSGST-TOT`, dealers' net positions in
 *   Treasury securities), millions of dollars, weekly; the newest 52 weeks of the whole series the API answers.
 * Dates are New York days. The Fed publishes each rate on the next business day at about 08:00 New York time.
 */
export default {
    id: 'nyfed-markets',
    describe: 'New York Fed Markets Data: reference rates (SOFR, EFFR, OBFR, TGCR, BGCR), repo and RRP operations, securities lending, primary dealer statistics; keyless',
    terms: 'nyfed',
    classes: ['nyfed.reference-rate', 'nyfed.sofr-averages', 'nyfed.repo-operation', 'nyfed.seclending-operation', 'nyfed.primary-dealer'],
    needs: [],
    optional: [],
    minEvery: '15m',
    params: { kind: ['rates', 'repo', 'seclending', 'pd'], series: 'string?' },
    requests({ kind, series }, { since } = {}) {
        const headers = { accept: 'application/json' };
        if (kind === 'rates') return [{ url: since ? `${API}/rates/all/search.json?startDate=${daysBefore(since, 10)}` : `${API}/rates/all/latest.json`, headers }];
        if (kind === 'repo') return [{ url: `${API}/rp/all/all/results/last/20.json`, headers }];
        if (kind === 'seclending') return [{ url: `${API}/seclending/all/results/summary/last/20.json`, headers }];
        if (kind === 'pd') {
            if (!/^[A-Z0-9_-]+$/.test(series ?? '')) throw new Error('nyfed-markets: pd needs a series key id (e.g. PDPOSGST-TOT)');
            return [{ url: `${API}/pd/get/${series}.json`, headers }];
        }
        throw new Error(`nyfed-markets: kind is "rates", "repo", "seclending" or "pd", not ${JSON.stringify(kind)}`);
    },
    parse({ kind, series }, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (kind === 'rates') {
                if (!Array.isArray(body.refRates)) throw new Error('nyfed-markets: no refRates in the answer');
                for (const r of body.refRates) {
                    const status = r.revisionIndicator === 'Y' ? 'revised' : null;
                    if (r.type === 'SOFRAI') {
                        const index = num(r.index);
                        if (index === null || !r.effectiveDate) continue;
                        records.push({
                            key: `SOFRAI:${r.effectiveDate}:${r.index}`,
                            class: 'nyfed.sofr-averages',
                            at: r.effectiveDate,
                            title: `SOFR averages ${r.effectiveDate}: 30-day ${r.average30day}, 90-day ${r.average90day}, 180-day ${r.average180day}; index ${r.index}`,
                            about: 'nyfed:SOFRAI',
                            data: { date: r.effectiveDate, average30: num(r.average30day), average90: num(r.average90day), average180: num(r.average180day), index },
                            ...withQuality({ u: { average30: AVERAGE_U, average90: AVERAGE_U, average180: AVERAGE_U, index: INDEX_U }, status }),
                        });
                        continue;
                    }
                    const rate = num(r.percentRate);
                    if (!RATES.has(r.type) || rate === null || !r.effectiveDate) continue;
                    records.push({
                        key: `${r.type}:${r.effectiveDate}:${r.percentRate}`,
                        class: 'nyfed.reference-rate',
                        at: r.effectiveDate,
                        title: `${r.type} ${r.effectiveDate}: ${r.percentRate}%, volume $${r.volumeInBillions} billion`,
                        about: `nyfed:${r.type}`,
                        data: {
                            rate: r.type, date: r.effectiveDate, value: rate,
                            p1: num(r.percentPercentile1), p25: num(r.percentPercentile25), p75: num(r.percentPercentile75), p99: num(r.percentPercentile99),
                            volume: num(r.volumeInBillions), targetFrom: num(r.targetRateFrom), targetTo: num(r.targetRateTo),
                        },
                        ...withQuality({ u: { value: RATE_U, p1: RATE_U, p25: RATE_U, p75: RATE_U, p99: RATE_U, volume: VOLUME_U }, status }),
                    });
                }
            }
            else if (kind === 'repo') {
                const ops = body.repo?.operations;
                if (!Array.isArray(ops)) throw new Error('nyfed-markets: no repo operations in the answer');
                for (const o of ops) {
                    const accepted = num(o.totalAmtAccepted);
                    if (!o.operationId || !o.operationDate || accepted === null) continue;
                    records.push({
                        key: `${o.operationId}:${o.auctionStatus}:${accepted}`,
                        class: 'nyfed.repo-operation',
                        at: o.operationDate,
                        title: `${o.operationType} ${o.operationDate} (${o.term}, ${o.operationId}): $${accepted} accepted`,
                        about: o.operationType === 'Reverse Repo' ? 'nyfed:rrp' : 'nyfed:repo',
                        data: {
                            id: o.operationId, type: o.operationType, status: o.auctionStatus ?? null, date: o.operationDate,
                            settlement: o.settlementDate ?? null, maturity: o.maturityDate ?? null, term: o.term ?? null,
                            termDays: num(o.termCalenderDays), method: o.operationMethod ?? null,
                            submitted: num(o.totalAmtSubmitted), accepted,
                            details: (o.details ?? []).map(d => ({
                                securityType: d.securityType, submitted: num(d.amtSubmitted), accepted: num(d.amtAccepted),
                                offeringRate: num(d.percentOfferingRate), awardRate: num(d.percentAwardRate),
                            })),
                        },
                    });
                }
            }
            else if (kind === 'seclending') {
                const ops = body.seclending?.operations;
                if (!Array.isArray(ops)) throw new Error('nyfed-markets: no securities lending operations in the answer');
                for (const o of ops) {
                    // An extension of loans outstanding has an extended par amount and no auction.
                    const accepted = num(o.totalParAmtAccepted), extended = num(o.totalParAmtExtended);
                    if (!o.operationId || !o.operationDate || (accepted === null && extended === null)) continue;
                    records.push({
                        key: `${o.operationId}:${o.auctionStatus}:${accepted ?? extended}`,
                        class: 'nyfed.seclending-operation',
                        at: o.operationDate,
                        title: `${o.operationType} ${o.operationDate} (${o.operationId}): $${accepted ?? extended} par ${accepted === null ? 'extended' : 'accepted'}`,
                        about: 'nyfed:seclending',
                        data: {
                            id: o.operationId, type: o.operationType, status: o.auctionStatus ?? null, date: o.operationDate,
                            settlement: o.settlementDate ?? null, maturity: o.maturityDate ?? null,
                            submitted: num(o.totalParAmtSubmitted), accepted, extended,
                        },
                    });
                }
            }
            else {
                const rows = body.pd?.timeseries;
                if (!Array.isArray(rows)) throw new Error('nyfed-markets: no primary dealer series in the answer');
                for (const r of rows.slice(-PD_ROWS)) {
                    const value = num(r.value);
                    if (value === null || !r.asofdate) continue;
                    records.push({
                        key: `${r.keyid}:${r.asofdate}:${r.value}`,
                        class: 'nyfed.primary-dealer',
                        at: r.asofdate,
                        title: `Primary dealers ${r.keyid} ${r.asofdate}: $${value} million`,
                        about: `nyfed:${r.keyid ?? series}`,
                        data: { series: r.keyid ?? series, date: r.asofdate, value },
                        ...withQuality({ u: printedU({ value: r.value }) }),
                    });
                }
            }
        }
        return clocked(records);
    },
};
