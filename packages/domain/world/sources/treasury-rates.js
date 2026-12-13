import { blocks, bodyOf, csvRows, DAY_CLOCK, num, tagText } from './text.js';

const BASE = 'https://home.treasury.gov';
/** "BC_1_5MONTH" → "1.5M", "BC_10YEAR" → "10Y" (the XML feed). */
const xmlTenor = tag => { const m = /^BC_(\d+(?:_5)?)(MONTH|YEAR)$/.exec(tag); return m ? `${m[1].replace('_', '.')}${m[2][0]}` : null; };
/** "1.5 Month" → "1.5M", "10 Yr" → "10Y" (the CSV). */
const csvTenor = head => { const m = /^([\d.]+) (Mo|Month|Yr)$/.exec(head.trim()); return m ? `${m[1]}${m[2] === 'Yr' ? 'Y' : 'M'}` : null; };

function record(date, curve) {
    const show = ['2Y', '10Y', '30Y'].filter(t => t in curve).map(t => `${t} ${curve[t]}`).join(', ');
    return { key: date, class: 'treasury.yield-curve', at: date, quality: { clock: DAY_CLOCK }, title: `Treasury par yield curve ${date}: ${show}`, about: 'treasury:par-yield-curve', data: { date, curve } };
}

function fromXml(text) {
    const out = [];
    for (const day of blocks(text, 'G_NEW_DATE')) {
        const [m, d, y] = (tagText(day, 'NEW_DATE') ?? '').split('-');
        if (!y) continue;
        const curve = {};
        for (const [, tag, value] of day.matchAll(/<(BC_[0-9A-Z_]+)>([^<]*)<\/\1>/g)) {
            const tenor = xmlTenor(tag), n = num(value);
            if (tenor && n !== null) curve[tenor] = n;
        }
        if (Object.keys(curve).length) out.push(record(`${y}-${m}-${d}`, curve));
    }
    return out;
}

function fromCsv(text) {
    const [head, ...rows] = csvRows(text);
    if (!head) return [];
    if (head[0] !== 'Date') throw new Error('treasury-rates: the CSV has no Date column');
    const tenors = head.map(csvTenor);
    return rows.map(row => {
        const [m, d, y] = row[0].split('/');
        const curve = {};
        row.forEach((v, i) => { const n = num(v); if (tenors[i] && n !== null) curve[tenors[i]] = n; });
        return record(`${y}-${m}-${d}`, curve);
    }).filter(r => Object.keys(r.data.curve).length);
}

/**
 * The Treasury daily par yield curve (keyless). `yield.xml` holds the current month; when `since` is known the CSV of
 * the month of `since` is read too, so the days between a month's last read and its end are not lost.
 */
export default {
    id: 'treasury-rates',
    describe: 'US Treasury daily par yield curve, one record per day with every tenor (home.treasury.gov), keyless',
    classes: ['treasury.yield-curve'],
    terms: 'treasury',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: {},
    requests(_params, { since } = {}) {
        const out = [{ url: `${BASE}/sites/default/files/interest-rates/yield.xml`, headers: { accept: 'application/xml' } }];
        if (since) {
            const month = since.slice(0, 7).replace('-', '');
            if (!/^\d{6}$/.test(month)) throw new Error(`treasury-rates: since is not an ISO time: ${since}`);
            out.push({ url: `${BASE}/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/all/${month}?type=daily_treasury_yield_curve&field_tdr_date_value_month=${month}&page&_format=csv`, headers: { accept: 'text/csv' } });
        }
        return out;
    },
    parse(_params, responses) {
        const byDate = new Map();
        for (const response of responses) {
            const text = bodyOf(response);
            for (const r of text.trimStart().startsWith('<') ? fromXml(text) : fromCsv(text)) if (!byDate.has(r.key)) byDate.set(r.key, r);
        }
        return [...byDate.values()].sort((a, b) => a.key.localeCompare(b.key));
    },
};
