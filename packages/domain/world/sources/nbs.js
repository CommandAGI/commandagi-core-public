import { bodyOf, pathOf, withQuality, ymd } from './text.js';

const API = 'https://data.stats.gov.cn/english/easyquery.htm';
/** NBS's databases: national monthly, quarterly and annual data. */
const DBS = { hgyd: 'M', hgjd: 'Q', hgnd: 'A' };

/** NBS's time code (`202609`, `2026C` for Q3, `2026`) as a period and the day it starts. */
function periodOf(code, frequency) {
    const s = String(code ?? '');
    let m;
    if (frequency === 'M' && (m = /^(\d{4})(\d{2})$/.exec(s))) return { period: `${m[1]}-${m[2]}`, date: ymd(m[1], Number(m[2]), 1) };
    if (frequency === 'Q' && (m = /^(\d{4})([A-D])$/.exec(s))) { const q = 'ABCD'.indexOf(m[2]) + 1; return { period: `${m[1]}-Q${q}`, date: ymd(m[1], 3 * q - 2, 1) }; }
    if (frequency === 'A' && /^\d{4}$/.test(s)) return { period: s, date: ymd(s, 1, 1) };
    return null;
}

/**
 * The National Bureau of Statistics of China's data portal (`easyquery.htm`, keyless JSON, the English pages): one
 * indicator code of a national database (`db: "hgyd", indicator: "A01010101"`: the CPI, the same month of the year
 * before = 100), the last 13 periods the portal shows by default. The portal answers HTTP 403 ("UrlACL") to an address
 * outside China (2026-10-12), so its monitors read it through a CN exit (`via="vpn" exit="CN"`): until one exists,
 * the read records `source_blocked { needs: "vpn:CN" }`. Written from the portal's documented answer shape, not a live
 * capture (the fixture says so). `dotcount` is the decimals NBS publishes: `quality.u`.
 */
export default {
    id: 'nbs',
    describe: "China NBS data portal (easyquery JSON): national monthly, quarterly, annual indicators; answers only Chinese addresses",
    terms: 'nbs',
    classes: ['nbs.observation'],
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { db: ['hgyd', 'hgjd', 'hgnd'], indicator: 'string' },
    requests({ db, indicator }) {
        if (!/^[A-Z][0-9A-Z]+$/.test(indicator ?? '')) throw new Error(`nbs: indicator is an NBS indicator code (A01010101), not ${JSON.stringify(indicator)}`);
        const dfwds = encodeURIComponent(JSON.stringify([{ wdcode: 'zb', valuecode: indicator }]));
        return [{ url: `${API}?m=QueryData&dbcode=${db}&rowcode=zb&colcode=sj&wds=%5B%5D&dfwds=${dfwds}`, headers: { accept: 'application/json' } }];
    },
    parse({ db }, responses) {
        const frequency = DBS[db];
        const records = [];
        for (const response of responses) {
            const body = JSON.parse(bodyOf(response));
            if (body.returncode !== 200 || !body.returndata) throw new Error(`nbs: ${pathOf(response.url)} answered returncode ${body.returncode}`);
            const names = {};
            for (const wd of body.returndata.wdnodes ?? []) for (const n of wd.nodes ?? []) names[`${wd.wdcode}:${n.code}`] = n;
            for (const node of body.returndata.datanodes ?? []) {
                if (!node.data?.hasdata) continue;
                const zb = node.wds?.find(w => w.wdcode === 'zb')?.valuecode, sj = node.wds?.find(w => w.wdcode === 'sj')?.valuecode;
                const p = periodOf(sj, frequency);
                const value = Number(node.data.strdata ?? node.data.data);
                if (!zb || !p || !Number.isFinite(value)) continue;
                const meta = names[`zb:${zb}`] ?? {};
                const decimals = Number.isInteger(node.data.dotcount) ? node.data.dotcount : null;
                const printed = node.data.strdata || String(value);
                records.push({
                    key: `${db}/${zb}:${p.period}:${printed}`,
                    class: 'nbs.observation',
                    at: p.date,
                    title: `${meta.cname ?? zb} ${p.period}: ${printed}`,
                    about: `nbs:${db}/${zb}`,
                    data: { series: `${db}/${zb}`, name: meta.cname ?? null, area: 'CN', frequency, period: p.period, date: p.date, value, unit: meta.unit || 'not stated', unitMult: null, decimals, obsStatus: null },
                    ...withQuality({ u: decimals !== null ? { value: { half: Number((0.5 * 10 ** -decimals).toPrecision(12)) } } : null }),
                });
            }
        }
        return records;
    },
};
