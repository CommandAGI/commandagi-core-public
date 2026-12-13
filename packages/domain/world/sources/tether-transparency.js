import { amountU, unixTime } from './crypto.js';
import { json } from './text.js';

const PART = /^(totaltokens|reserve_balance|quarantined)_(.+)$/;
const half = (value, printed) => amountU(value, { printed: String(printed) })?.half ?? 0;

/**
 * Tether's transparency figures for USD₮ (docs/sources.md § tether-transparency): `app.tether.to/transparency.json`,
 * the JSON tether.to/en/transparency draws. Per chain: tokens authorised (`totaltokens_<chain>`), authorised and not
 * issued (`reserve_balance_<chain>`) and quarantined; in all: total assets, total liabilities and shareholders' equity.
 * `at` is the JSON's `id`, which the page shows as "Last Update" (a Unix time, read from the page's script on
 * 2026-10-13). These are the issuer's own figures, not an auditor's attestation.
 */
export default {
    id: 'tether-transparency',
    describe: "Tether's transparency figures: USDT authorised, not issued and quarantined per chain; total assets and liabilities; keyless",
    classes: ['crypto.issuer-supply', 'crypto.reserves'],
    terms: 'tether',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: {},
    requests() {
        return [{ url: 'https://app.tether.to/transparency.json', headers: { accept: 'application/json' } }];
    },
    parse(_params, responses) {
        const usdt = json(responses[0])?.data?.usdt;
        if (!usdt || !Number.isInteger(usdt.id)) throw new Error('tether-transparency: no USDT figures');
        const at = unixTime(usdt.id), about = 'stablecoin:usdt';
        const chains = new Map();
        for (const [name, printed] of Object.entries(usdt)) {
            const m = PART.exec(name);
            if (!m) continue;
            const value = Number(printed);
            if (!Number.isFinite(value)) throw new Error(`tether-transparency: ${name} is not a number`);
            if (!chains.has(m[2])) chains.set(m[2], {});
            chains.get(m[2])[m[1]] = [value, printed];
        }
        const records = [];
        const total = { issued: 0, authorizedNotIssued: 0, quarantined: 0, u: { issued: 0, authorizedNotIssued: 0, quarantined: 0 } };
        for (const [chain, p] of [...chains].sort(([a], [b]) => (a < b ? -1 : 1))) {
            const [issued, issuedText] = p.totaltokens ?? [0, '0'];
            if (!issued) continue;
            const [notIssued, notIssuedText] = p.reserve_balance ?? [0, '0'];
            const [quarantined, quarantinedText] = p.quarantined ?? [0, '0'];
            const u = { issued: half(issued, issuedText), authorizedNotIssued: half(notIssued, notIssuedText), quarantined: half(quarantined, quarantinedText) };
            // Circulating is issued less what Tether holds: its rounding is the sum of the parts' (a bound).
            const circulating = issued - notIssued - quarantined;
            records.push(record(chain, { issued, authorizedNotIssued: notIssued, quarantined, circulating }, { ...u, circulating: u.issued + u.authorizedNotIssued + u.quarantined }));
            total.issued += issued; total.authorizedNotIssued += notIssued; total.quarantined += quarantined;
            for (const k of Object.keys(total.u)) total.u[k] += u[k];
        }
        const circulating = total.issued - total.authorizedNotIssued - total.quarantined;
        records.push(record('all', { issued: total.issued, authorizedNotIssued: total.authorizedNotIssued, quarantined: total.quarantined, circulating },
            { ...total.u, circulating: total.u.issued + total.u.authorizedNotIssued + total.u.quarantined }));
        const assets = Number(usdt.total_assets), liabilities = Number(usdt.total_liabilities), equity = usdt.shareholder_eq == null ? null : Number(usdt.shareholder_eq);
        if (!Number.isFinite(assets) || !Number.isFinite(liabilities)) throw new Error('tether-transparency: no total assets or liabilities');
        const ru = shown({ assets: half(assets, usdt.total_assets), liabilities: half(liabilities, usdt.total_liabilities), equity: equity === null ? 0 : half(equity, usdt.shareholder_eq) });
        records.push({
            key: `tether:usdt:reserves:${at}`, class: 'crypto.reserves', at, about,
            title: `Tether (USDT) ${at.slice(0, 10)}: assets $${Math.round(assets).toLocaleString('en-US')}, liabilities $${Math.round(liabilities).toLocaleString('en-US')}`,
            data: { issuer: 'tether', token: 'usdt', assets, liabilities, equity, currency: 'USD' },
            quality: { ...(Object.keys(ru).length ? { u: ru } : {}), clock: { sd: 500 } },
        });
        return records;

        function record(chain, data, u) {
            const us = shown(u);
            return {
                key: `tether:usdt:${chain}:${at}`, class: 'crypto.issuer-supply', at, about,
                title: `USDT on ${chain} (Tether, ${at.slice(0, 10)}): ${Math.round(data.circulating).toLocaleString('en-US')} circulating`,
                data: { issuer: 'tether', token: 'usdt', chain, ...data, burned: null },
                quality: { ...(Object.keys(us).length ? { u: us } : {}), clock: { sd: 500 } },
            };
        }
    },
};

/** The halves worth saying, rounded to six digits. */
function shown(u) {
    return Object.fromEntries(Object.entries(u).filter(([, h]) => h > 0).map(([k, h]) => [k, { half: Number(h.toPrecision(6)) }]));
}
