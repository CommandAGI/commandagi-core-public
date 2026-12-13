import { clip, clocked, json, num, printedU, ymd } from './text.js';

const CODE = /^\d{4,6}[A-Z]?$/;
/** A Minguo (ROC) date, `1151012` or `11509`, as an ISO day: the year plus 1911. */
function rocDay(text) {
    const m = /^(\d{2,3})(\d{2})(\d{2})?$/.exec(String(text ?? '').trim());
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
    return ymd(Number(m[1]) + 1911, Number(m[2]), m[3] ? Number(m[3]) : 1);
}
const F = {
    published: '出表日期', month: '資料年月', code: '公司代號', name: '公司名稱', industry: '產業別',
    revenue: '營業收入-當月營收', priorMonth: '營業收入-上月營收', priorYear: '營業收入-去年當月營收',
    momPct: '營業收入-上月比較增減(%)', yoyPct: '營業收入-去年同月增減(%)',
    cumulative: '累計營業收入-當月累計營收', cumulativePriorYear: '累計營業收入-去年累計營收', cumulativeYoyPct: '累計營業收入-前期比較增減(%)', note: '備註',
};

/**
 * The Taiwan Stock Exchange's monthly revenue summary of listed companies (docs/sources.md § twse-revenue), keyless:
 * OpenAPI `opendata/t187ap05_L`, the newest month of every listed company (about 870 rows), kept for the named
 * `companies` (stock codes). Companies report by the 10th of the next month; the table is remade each day. One
 * record per company and month, key `<code>:<month>:<revenue>` (a restated month is a new record). Amounts are in
 * thousands of New Taiwan dollars, as the table prints them; the percentages are the exchange's own.
 */
export default {
    id: 'twse-revenue',
    describe: 'TWSE monthly revenue of named listed companies (OpenAPI t187ap05_L, Open Government Data License), keyless',
    classes: ['semi.monthly-revenue'],
    terms: 'twse',
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { companies: 'string[]' },
    requests({ companies }) {
        for (const c of companies) if (!CODE.test(c)) throw new Error(`twse-revenue: a stock code is digits (2330), not ${JSON.stringify(c)}`);
        return [{ url: 'https://openapi.twse.com.tw/v1/opendata/t187ap05_L', headers: { accept: 'application/json' } }];
    },
    parse({ companies }, responses) {
        const wanted = new Set(companies);
        const records = [];
        for (const response of responses) {
            const rows = json(response);
            if (!Array.isArray(rows)) throw new Error('twse-revenue: not a list of rows');
            for (const r of rows) {
                const code = String(r[F.code] ?? '').trim(), month = rocDay(r[F.month]), published = rocDay(r[F.published]);
                const revenue = num(r[F.revenue]);
                if (!wanted.has(code) || !month || !published || revenue === null) continue;
                const pct = name => num(r[F[name]]);
                const note = String(r[F.note] ?? '').trim();
                records.push({
                    key: `${code}:${month.slice(0, 7)}:${revenue}`, class: 'semi.monthly-revenue', at: month, about: `twse:${code}`,
                    title: `${r[F.name]} (${code}) ${month.slice(0, 7)} revenue: NT$${revenue} thousand (${pct('yoyPct')?.toFixed(1) ?? '?'}% on a year)`,
                    data: {
                        code, name: String(r[F.name]).trim(), industry: r[F.industry] || null, month, revenue,
                        priorMonth: num(r[F.priorMonth]), priorYear: num(r[F.priorYear]), momPct: pct('momPct'), yoyPct: pct('yoyPct'),
                        cumulative: num(r[F.cumulative]), cumulativePriorYear: num(r[F.cumulativePriorYear]), cumulativeYoyPct: pct('cumulativeYoyPct'),
                        note: note && note !== '-' ? clip(note, 300) : null, published,
                    },
                    quality: { u: printedU({ revenue: r[F.revenue] }) },
                });
            }
        }
        return clocked(records);
    },
};
