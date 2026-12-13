import { bodyOf, clocked, num, secret } from './text.js';
import { symbolIndex, symbolKey } from './symbols.js';

const pad = n => String(n).padStart(2, '0');

/** The half-month file that holds a day: `a` the 1st to the 15th, `b` the 16th to the end. */
function half(day) {
    const [y, m, d] = day.slice(0, 10).split('-').map(Number);
    return { y, m, h: d <= 15 ? 'a' : 'b' };
}
function nextHalf({ y, m, h }) {
    if (h === 'a') return { y, m, h: 'b' };
    return m === 12 ? { y: y + 1, m: 1, h: 'a' } : { y, m: m + 1, h: 'a' };
}

const FILES = 'https://www.sec.gov/files/data/fails-deliver-data/';
/** The SEC's page that links every published half (a newest path, older ones under `/files/data/other/…`). */
export const FTD_INDEX = 'https://www.sec.gov/data-research/sec-markets-data/fails-deliver-data';
const nameOf = ({ y, m, h }) => `cnsfails${y}${pad(m)}${h}`;
const order = ({ y, m, h }) => `${y}${pad(m)}${h}`;
/** The half a read asks for: the one after `since`'s, or the one holding `start` on a first read. */
const wantedOf = ({ start }, since) => (since ? nextHalf(half(since)) : half(start));
const isIndex = r => r.url === FTD_INDEX;

/** The published halves the index links, each with its URL (`cnsfails202308b_0.zip`: a re-posted file). */
function listed(html) {
    const out = new Map();
    for (const [, path, y, m, h] of html.matchAll(/href="(\/files\/[^"]*?\/cnsfails(\d{4})(\d{2})([ab])(?:_\d+)?\.zip)"/g)) {
        const at = { y: Number(y), m: Number(m), h };
        if (!out.has(order(at))) out.set(order(at), { ...at, url: `https://www.sec.gov${path}` });
    }
    return [...out.values()].sort((a, b) => order(a).localeCompare(order(b)));
}

/**
 * SEC fails-to-deliver data (keyless; the SEC asks every client for a user agent with a contact): the CNS fails of
 * every security, one zip archive per half month (`cnsfails<YYYYMM><a|b>.zip`), published about two weeks after the
 * half ends. One half a read: the half after the one `since` falls in, or the half holding `start` on a first read.
 *
 * The read asks the half's file at the current path (`missing`: a 404 is an answer). On a 404, `more` reads the SEC's
 * index page: the SEC moves older files to another path, and may re-post one under another name, so the index names
 * the file. When the index links the half, or a later half (a half the SEC never posted), `more` asks that file; when
 * it links nothing at or after the half, the half is not published yet: the read is a gap (`not_observed`), not a
 * failure, and the next tick asks again (on 2026-11-20 every source asked for 2026-11's first half, which the SEC
 * posts at the month's end, and 36 reads failed with HTTP 404).
 *
 * The archive holds one pipe-separated text file. `parse` is synchronous over text, so the request says `unzip: true`:
 * the ingest runtime unzips the answer with `packages/domain/world/zip.js` (`readZip`) and gives `parse` the text
 * (docs/sources.md § sec-ftd). `parse` refuses an answer that is still a zip.
 *
 * A row is the fails outstanding at the end of a settlement date (not new fails that day). `price` is the SEC's
 * closing price of the day before. Key `<cusip>:<settlement date>:<quantity>`.
 */
export default {
    id: 'sec-ftd',
    describe: 'SEC fails-to-deliver by settlement date for named symbols (semi-monthly zip files); needs a user agent',
    terms: 'sec',
    classes: ['market.ftd'],
    needs: ['sec.USER_AGENT'],
    optional: [],
    minEvery: '1d',
    rate: { by: 'sec', limits: [{ per: '1s', max: 10 }] },
    params: { symbols: 'string[]', start: 'string' },
    requests({ start }, { secrets, since } = {}) {
        const agent = secret(secrets, 'sec.USER_AGENT', 'sec-ftd');
        if (!since && !/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new Error('sec-ftd: start is a date (YYYY-MM-DD)');
        return [{ url: `${FILES}${nameOf(wantedOf({ start }, since))}.zip`, headers: { 'user-agent': agent, accept: 'application/zip' }, unzip: true, missing: true }];
    },
    more({ start }, responses, { secrets, since } = {}) {
        if (!responses.some(r => r.status === 404)) return [];
        const agent = secret(secrets, 'sec.USER_AGENT', 'sec-ftd');
        const index = responses.find(isIndex);
        if (!index) return [{ url: FTD_INDEX, headers: { 'user-agent': agent, accept: 'text/html' } }];
        const wanted = order(wantedOf({ start }, since));
        const file = listed(index.text).find(f => order(f) >= wanted);
        return file ? [{ url: file.url, headers: { 'user-agent': agent, accept: 'application/zip' }, unzip: true, missing: true }] : [];
    },
    parse({ symbols, start }, responses, { since } = {}) {
        const wanted = symbolIndex(symbols);
        const records = [];
        const files = responses.filter(r => !isIndex(r) && r.status !== 404);
        if (!files.length) {
            const half = nameOf(wantedOf({ start }, since));
            const index = responses.find(isIndex);
            if (!index) throw new Error(`sec-ftd: ${half}.zip answered HTTP 404 and the index was not read`);
            const linked = listed(index.text).find(f => order(f) >= order(wantedOf({ start }, since)));
            if (linked) throw new Error(`sec-ftd: the index links ${linked.url} and it answered HTTP 404`);
            return { records, gap: { state: 'not_observed', reason: `${half} is not published yet: the SEC's index links no half from it on` } };
        }
        for (const response of files) {
            const text = bodyOf(response);
            if (text.startsWith('PK')) throw new Error('sec-ftd: the answer is a zip archive; the runtime unzips a request marked unzip');
            const lines = text.split(/\r?\n/);
            if (!/^SETTLEMENT DATE\|CUSIP\|SYMBOL\|QUANTITY \(FAILS\)\|DESCRIPTION\|PRICE$/.test(lines[0]?.trim() ?? '')) throw new Error('sec-ftd: not a fails-to-deliver file');
            for (const line of lines.slice(1)) {
                const [d, cusip, symbol, quantity, description, price] = line.split('|');
                const asked = symbol ? wanted.get(symbolKey(symbol)) : null;
                const qty = num(quantity);
                if (!asked || !/^\d{8}$/.test(d ?? '') || qty === null) continue;
                const date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
                records.push({
                    key: `${cusip}:${date}:${qty}`,
                    class: 'market.ftd',
                    at: date,
                    title: `${symbol} fails to deliver ${date}: ${qty} shares`,
                    about: `ticker:${asked}`,
                    data: { date, cusip, symbol, quantity: qty, description: (description ?? '').trim() || null, price: num(price) },
                });
            }
        }
        return clocked(records);
    },
};
