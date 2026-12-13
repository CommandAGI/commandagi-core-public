import { bodyOf, json } from './text.js';
import { cik10, secHeaders } from './sec.js';

const ROOT = 'https://www.sec.gov/Archives/edgar/daily-index';
/** The most daily files one read takes: a read that is days behind catches up a week a read. */
export const DAYS_A_READ = 5;
/** The most CIKs one source follows: its params are one trigger's row. */
export const MAX_CIKS = 400;

/** "8-K" → "8-k", "SC 13G/A" → "sc-13g-a": a form as one segment of a dotted class (as sec-filings writes it). */
const formSlug = form => form.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^-|-$/g, '');
/** 20261113 → 2026-11-13. */
const isoDay = ymd => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;
/** The quarter folder of a day: `2026/QTR4`. */
const quarterOf = ymd => `${ymd.slice(0, 4)}/QTR${Math.floor((Number(ymd.slice(4, 6)) - 1) / 3) + 1}`;
/** The quarter after a quarter folder's. */
const nextQuarter = q => {
    const [y, n] = [Number(q.slice(0, 4)), Number(q.slice(-1))];
    return n === 4 ? `${y + 1}/QTR1` : `${y}/QTR${n + 1}`;
};
const ymdOf = date => date.toISOString().slice(0, 10).replaceAll('-', '');
/** The day after a day, both `YYYYMMDD`. */
const dayAfter = ymd => ymdOf(new Date(Date.parse(isoDay(ymd)) + 86_400_000));
/** The first day a read wants: the day after the watermark, else `start`, else none (the newest file). */
const fromOf = ({ start }, watermark) => (watermark ? dayAfter(watermark) : start ? start.replaceAll('-', '') : null);
const textHeaders = secrets => ({ ...secHeaders(secrets), accept: 'text/plain' });
const IDX = /^form\.(\d{8})\.idx$/;

/** The daily form files a quarter's listing names, by day. */
function daysListed(responses) {
    const days = [];
    for (const r of responses) {
        // A later quarter's listing is optional: one not yet made answered with no body.
        if (!r.url.endsWith('/index.json') || !(r.status >= 200 && r.status < 300)) continue;
        for (const item of json(r).directory?.item ?? []) {
            const day = IDX.exec(item.name ?? '')?.[1];
            if (day) days.push(day);
        }
    }
    return [...new Set(days)].sort();
}

/** One line of a form file: form type, company, CIK, date filed and the filing's file, read from the right. */
const LINE = /^(.+?)\s{2,}(.+?)\s+(\d{1,10})\s+(\d{8})\s+(edgar\/data\/\d+\/(\d{10}-\d{2}-\d{6})\.txt)\s*$/;

/**
 * SEC EDGAR's daily form index (docs/sources.md § sec-daily-index): every filing EDGAR disseminated in a day, one file a
 * business day (`form.YYYYMMDD.idx`, about 1.5 MB, published that night), read for the filers `ciks` names. One request
 * reads the filings of a group of companies (an industry of the public record), where `sec-filings` reads one company:
 * 200 companies cost one daily file, not 200 submissions. A read lists the quarter's folder (`index.json`, and the next
 * quarter's once it has begun), then takes the daily files after its watermark, at most {@link DAYS_A_READ}; its
 * watermark is the last day it read. A first read starts at `start` (a day), or with the newest file.
 *
 * Class `sec.indexed.<form>`. Key: the accession number. The index gives the day filed, not the time EDGAR accepted
 * it, nor an 8-K's items: those are in `sec-filings`.
 */
export default {
    id: 'sec-daily-index',
    describe: "SEC EDGAR's daily form index: the filings of a list of companies, one daily file a read for all of them",
    classes: ['sec.indexed.*'],
    terms: 'sec',
    needs: ['sec.USER_AGENT'],
    optional: [],
    minEvery: '1h',
    rate: { by: 'sec', limits: [{ per: '1s', max: 10 }] },
    params: { ciks: 'string[]', start: 'string?' },
    requests(params, { secrets, watermark, now } = {}) {
        if (!params.ciks?.length || params.ciks.length > MAX_CIKS) throw new Error(`sec-daily-index: ciks names 1 to ${MAX_CIKS} companies`);
        params.ciks.forEach(cik10);
        if (params.start !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(params.start)) throw new Error('sec-daily-index: start is a day (YYYY-MM-DD)');
        const from = fromOf(params, watermark);
        const today = now ? ymdOf(now) : from;
        if (!today) throw new Error('sec-daily-index: a first read with no start needs the time');
        // The quarters from the first wanted day to today's (at most four: a read stays small); a quarter after the first
        // may not be listed yet on its first days, so its listing is optional.
        const quarters = [quarterOf(from ?? today)];
        while (quarters.length < 4 && quarters.at(-1) < quarterOf(today)) quarters.push(nextQuarter(quarters.at(-1)));
        return quarters.map((q, i) => ({ url: `${ROOT}/${q}/index.json`, headers: secHeaders(secrets), ...(i ? { optional: true } : {}) }));
    },
    more(params, responses, { secrets, watermark } = {}) {
        const from = fromOf(params, watermark);
        const listed = daysListed(responses);
        const days = from ? listed.filter(d => d >= from).slice(0, DAYS_A_READ) : listed.slice(-1);
        return days.map(d => ({ url: `${ROOT}/${quarterOf(d)}/form.${d}.idx`, headers: textHeaders(secrets) }));
    },
    parse(params, responses, { watermark } = {}) {
        const wanted = new Set(params.ciks.map(cik10));
        const byAccession = new Map();
        let last = watermark ?? null;
        // The first quarter's listing is required: a refusal of it is a failed read, never zero records.
        json(responses[0]);
        for (const r of responses) {
            const day = /\/form\.(\d{8})\.idx$/.exec(r.url)?.[1];
            if (!day) continue;
            const text = bodyOf(r);
            if (!/^Description:\s+Daily Index of EDGAR Dissemination Feed by Form Type/.test(text)) throw new Error(`sec-daily-index: form.${day}.idx is not a daily form index`);
            for (const line of text.split(/\r?\n/)) {
                const m = LINE.exec(line);
                if (!m) continue;
                const [, form, company, cik, filed, file, accession] = m;
                const id = cik.padStart(10, '0');
                if (!wanted.has(id) || byAccession.has(accession)) continue;
                const name = company.replace(/\s+/g, ' ').trim();
                byAccession.set(accession, {
                    key: accession,
                    class: `sec.indexed.${formSlug(form.trim())}`,
                    at: isoDay(filed),
                    title: `${name} ${form.trim()} (filed ${isoDay(filed)})`,
                    about: `cik:${id}`,
                    data: { cik: id, company: name, accession, form: form.trim(), filingDate: isoDay(filed), indexDay: isoDay(day), document: `https://www.sec.gov/Archives/${file}` },
                });
            }
            if (!last || day > last) last = day;
        }
        return { records: [...byAccession.values()], ...(last ? { watermark: last } : {}) };
    },
};
