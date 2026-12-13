import { json, secret, withQuality } from './text.js';

/**
 * UN Comtrade goods flows (docs/sources.md § comtrade): one reporter's imports and exports with a partner, by HS code,
 * monthly (`M`) or annual (`A`). The request names no period: Comtrade then answers its latest year of periods for the
 * reporter, so the adapter reads no clock. The key holds the value: a reporter's revision is a new record. The key goes
 * in the `Ocp-Apim-Subscription-Key` header, never in the URL.
 */
export default {
    id: 'comtrade',
    describe: 'UN Comtrade trade flows by reporter, partner and HS code, monthly or annual; needs a Comtrade key',
    classes: ['comtrade.flow'],
    terms: 'comtrade',
    needs: ['comtrade.API_KEY'],
    optional: [],
    minEvery: '1d',
    rate: { by: 'comtrade', limits: [{ per: '1s', max: 1 }, { per: '1d', max: 500 }] },
    params: { frequency: ['M', 'A'], reporter: 'string', partner: 'string?', commodities: 'string[]?', flows: 'string[]?' },
    requests({ frequency, reporter, partner = '0', commodities = ['TOTAL'], flows = ['M', 'X'] }, { secrets } = {}) {
        const key = secret(secrets, 'comtrade.API_KEY', 'comtrade');
        // `all`: every partner (Comtrade answers each when partnerCode is empty), as the world-model's grid reads the G20.
        // The totals over second partner, customs procedure and transport mode only: without them China's and
        // Germany's answers held each breakdown too, and Germany's reached the 100 000-record cap (2026-11-04).
        const query = new URLSearchParams({ reporterCode: reporter, partnerCode: partner === 'all' ? '' : partner, partner2Code: '0', customsCode: 'C00', motCode: '0', cmdCode: commodities.join(','), flowCode: flows.join(','), includeDesc: 'true' });
        return [{ url: `https://comtradeapi.un.org/data/v1/get/C/${frequency}/HS?${query}`, headers: { accept: 'application/json', 'ocp-apim-subscription-key': key } }];
    },
    parse({ frequency }, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (body.error) throw new Error(`comtrade: ${body.error}`);
            if (!Array.isArray(body.data)) throw new Error('comtrade: no data in the answer');
            for (const r of body.data) {
                const value = r.primaryValue;
                if (typeof value !== 'number' || !r.period) continue;
                const period = String(r.period);
                const at = period.length === 6 ? `${period.slice(0, 4)}-${period.slice(4)}-01` : `${period.slice(0, 4)}-01-01`;
                const flow = r.flowDesc ?? r.flowCode, cmd = r.cmdCode;
                records.push({
                    key: `${frequency}:${r.reporterCode}:${r.partnerCode}:${r.partner2Code}:${r.flowCode}:${cmd}:${r.customsCode}:${r.motCode}:${period}:${value}`,
                    class: 'comtrade.flow',
                    at,
                    title: `${r.reporterDesc ?? r.reporterCode} ${String(flow).toLowerCase()} ${r.partnerDesc ?? r.partnerCode}, HS ${cmd}, ${period}: $${value}`,
                    about: `comtrade:${r.reporterCode}:${r.partnerCode}`,
                    data: { reporter: r.reporterCode, reporterIso: r.reporterISO ?? null, partner: r.partnerCode, partnerIso: r.partnerISO ?? null, flow: r.flowCode, commodity: cmd, commodityName: r.cmdDesc ?? null, classification: r.classificationCode ?? null, period, value, fob: r.fobvalue ?? null, cif: r.cifvalue ?? null, netWeightKg: r.netWgt || null, reported: r.isReported ?? null },
                    // isReported false: Comtrade estimated or converted the figure.
                    ...withQuality({ status: r.isReported === false ? 'estimate' : null }),
                });
            }
        }
        return records;
    },
};
