import { bodyOf, clip, decodeEntities, fnv32, MONTHS, plain, ymd } from './text.js';

const SITE = 'https://www.usa.gov';
const LIST = `${SITE}/find-active-challenge`;
/** The most challenge pages a pass takes: the list shows a few dozen at most. */
const MAX_PAGES = 60;
/**
 * The challenge pages one read takes. The list page and these fit the six requests a minute that the crawl delay allows
 * (the pacer refuses a read larger than one window), so a pass over the list is several reads, each carrying on from
 * the last page the one before it read (the watermark).
 */
const PER_READ = 5;

/** The slugs the list names, in its order. */
const slugsOf = list => [...new Set([...list.matchAll(/href="\/challenges\/([A-Za-z0-9_-]+)"/g)].map(m => m[1]))].slice(0, MAX_PAGES);
/** The cursor: the last challenge a read took, or null at the start of a pass. */
function cursorOf(watermark) {
    if (!watermark) return null;
    let state;
    try { state = JSON.parse(watermark); }
    catch { throw new Error('usagov-challenges: invalid watermark'); }
    if (state?.after !== null && typeof state?.after !== 'string') throw new Error('usagov-challenges: invalid watermark');
    return state.after;
}
/** The read's share of the list: after the cursor's challenge (the start when the list no longer names it), at most PER_READ. */
function shareOf(list, watermark) {
    const slugs = slugsOf(list);
    const found = slugs.indexOf(cursorOf(watermark)) + 1;
    const from = found < slugs.length ? found : 0;
    return { all: slugs, batch: slugs.slice(from, from + PER_READ), from };
}

/** `9/18/2026 4:00 PM ET` → 2026-09-18, or null. USA.gov prints month/day/year. */
function dayOf(text) {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(plain(text ?? ''));
    return m ? ymd(m[3], Number(m[1]), Number(m[2])) : null;
}
/** A page's Key information table as { label: cell html }. */
function table(html) {
    const t = /<table[^>]*>[\s\S]*?<\/table>/.exec(html)?.[0] ?? '';
    return Object.fromEntries([...t.matchAll(/<tr><th>([^<]*)<\/th><td>([\s\S]*?)<\/td><\/tr>/g)].map(m => [plain(m[1]), m[2]]));
}
/** The lines of a cell: each list item, paragraph or line break is one (`<li>`, `<p>`, `<br>`); blank lines are dropped. */
const items = cell => (cell == null ? [] : cell.replace(/<br\s*\/?>|<\/p>|<\/li>/g, '\n').split('\n').map(plain).filter(Boolean));
/** The cash prize pool, from the table's own `Total cash prizes: $126,000` (or `Cash prize: $650,000`, or `… up to $550,000, split …`) line. */
function cash(prizes) {
    for (const p of prizes) {
        const m = /^(?:Total cash prizes|Cash prizes?):\s*(up to )?\$([\d,]+(?:\.\d+)?)(?=$|[\s,;.])/i.exec(p);
        if (m) return { amount: Number(m[2].replace(/,/g, '')), upTo: Boolean(m[1]) };
    }
    return null;
}

/**
 * The federal challenges and prize competitions USA.gov lists as active (docs/sources.md § usagov-challenges). Challenge.gov
 * was sunset on 2026-03-30 (its pages say so) and has no feed: its `/api/challenges` answers 404, and USA.gov's
 * "Browse active challenges" is the list it points to. The list page names each challenge's page
 * (`/challenges/<slug>`), and each page has a Key information table: sponsoring agency, start and end date, challenge
 * type and prizes. The prize pool is read only from the table's `Total cash prizes:` item; the page's prose is kept as
 * the summary, never interpreted. USA.gov's robots.txt asks for a 10 second crawl delay, six requests a minute, and the
 * pacer refuses a read larger than that. A read therefore takes the list and at most five challenge pages; its watermark
 * is the last challenge it took, and the next read goes on after it. A read that leaves challenges unread says so (a
 * `gap`); the read that takes the last one starts the next pass at the top of the list.
 *
 * Class `usagov.challenge`. Key `<slug>:<FNV-1a of title, start, end and cash prize>`: a moved date or a changed prize is a new record.
 */
export default {
    id: 'usagov-challenges',
    describe: 'USA.gov active federal challenges and prize competitions (the successor of Challenge.gov): sponsoring agency, start and end day, type, cash prize; keyless',
    classes: ['usagov.challenge'],
    terms: 'usa-gov',
    needs: [],
    optional: [],
    minEvery: '1h',
    rate: { by: 'usa-gov', limits: [{ per: '1m', max: 6 }] },
    params: {},
    requests() {
        return [{ url: LIST, headers: { accept: 'text/html' } }];
    },
    more(_params, responses, ctx) {
        const { all, batch } = shareOf(bodyOf(responses[0]), ctx?.watermark);
        if (!all.length) throw new Error('usagov-challenges: the list names no challenge');
        return batch.map(s => ({ url: `${SITE}/challenges/${s}`, headers: { accept: 'text/html' } }));
    },
    parse(_params, responses, ctx) {
        const list = bodyOf(responses[0]);
        if (!/Browse active challenges from the government/.test(list)) throw new Error('usagov-challenges: not the active challenges list');
        const records = [];
        for (const response of responses.slice(1)) {
            const html = bodyOf(response);
            const slug = /<link rel="canonical" href="https:\/\/www\.usa\.gov\/challenges\/([A-Za-z0-9_-]+)"/.exec(html)?.[1];
            const title = plain(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? '');
            const rows = table(html);
            const opens = dayOf(rows['Start date']), closes = dayOf(rows['End date']);
            if (!slug || !title || !rows['Sponsoring agency'] || !opens) throw new Error(`usagov-challenges: ${response.url} is not a challenge page`);
            const agency = plain(rows['Sponsoring agency']);
            const prizes = items(rows.Prizes), types = items(rows['Challenge type']);
            const pool = cash(prizes), prize = pool?.amount ?? null;
            const intro = /<p class="usa-intro[^"]*">([\s\S]*?)<\/p>/.exec(html)?.[1];
            const body = /<div class="usa-prose body-copy">([\s\S]*?)<table/.exec(html)?.[1];
            const stamp = /LAST UPDATED:\s*([A-Z][a-z]+) (\d{1,2}), (\d{4})/.exec(html);
            const updated = stamp && MONTHS.includes(stamp[1]) ? ymd(stamp[3], MONTHS.indexOf(stamp[1]) + 1, stamp[2]) : null;
            records.push({
                key: `${slug}:${fnv32([title, opens, closes, prize].join('\u001f'))}`,
                class: 'usagov.challenge',
                at: opens,
                title: clip(`${agency}: ${title}, ${closes ? `${opens} to ${closes}` : `from ${opens}`}${prize !== null ? `, $${prize.toLocaleString('en-US')} in cash prizes` : ''}`, 300),
                about: `challenge:${slug}`,
                data: {
                    slug,
                    title,
                    agency,
                    opens,
                    closes,
                    types,
                    prizes,
                    cashPrize: prize,
                    cashPrizeQualifier: pool?.upTo ? 'up to' : null,
                    currency: 'USD',
                    tagline: intro ? clip(plain(intro), 300) : null,
                    summary: body ? clip(decodeEntities(plain(body)), 1000) : null,
                    updated,
                    url: `${SITE}/challenges/${slug}`,
                },
            });
        }
        if (!records.length) throw new Error('usagov-challenges: no challenge page was read');
        const { all, batch, from } = shareOf(list, ctx?.watermark);
        const left = all.length - from - batch.length;
        return {
            records,
            watermark: JSON.stringify({ after: left > 0 ? batch.at(-1) : null }),
            ...(left > 0 ? { gap: { state: 'not_observed', reason: `${left} of ${all.length} challenges are not read yet: the crawl delay allows ${PER_READ} pages a read, and the next read goes on after ${batch.at(-1)}` } } : {}),
        };
    },
};
