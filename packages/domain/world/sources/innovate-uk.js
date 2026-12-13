import { bodyOf, clip, decodeEntities, fnv32, MONTHS, plain, ymd } from './text.js';

const SITE = 'https://apply-for-innovation-funding.service.gov.uk';
const LISTING = `${SITE}/competition/search`;
/** The listing shows ten competitions a page and has no larger page. */
const PAGE_SIZE = 10;
const MAX_PAGES = 20;

/** "19 November 2026" → 2026-11-19, or null. */
function day(text) {
    const m = /^(\d{1,2}) ([A-Z][a-z]+) (\d{4})$/.exec(plain(text ?? ''));
    const month = m ? MONTHS.indexOf(m[2]) + 1 : 0;
    return month ? ymd(m[3], month, m[1]) : null;
}
/** The number the listing says it holds ("29 competitions"). */
export const listedCount = html => Number(/<h2[^>]*>\s*(\d+) competitions?\s*<\/h2>/.exec(html)?.[1] ?? 0);
const page = n => ({ url: n ? `${LISTING}?page=${n}` : LISTING, headers: { accept: 'text/html' } });
/** The inner HTML of the first `wysiwyg-styles` div at or after `from`, as published; null when none. */
function wysiwyg(html, from) {
    if (from < 0) return null;
    const open = /<div class="[^"]*wysiwyg-styles[^"]*">/.exec(html.slice(from));
    if (!open) return null;
    const start = from + open.index + open[0].length, end = html.indexOf('</div>', start);
    return end < 0 ? null : html.slice(start, end).trim() || null;
}

/**
 * A competition's overview page (`/competition/<id>/overview/<uuid>`), read by its markup: the Summary tab's
 * "Description" block (HTML as Innovate UK published it), its "Funding type" and "Project size", and the close time the
 * header prints. A page whose title is not the competition's is refused.
 */
export function competitionDetail(html, data) {
    const title = decodeEntities(/<h1[^>]*>[\s\S]*?<\/span>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim();
    if (!/<span class="govuk-caption-l">Funding competition<\/span>/.test(html) || title !== data.title) throw new Error('innovate-uk: not the competition asked for');
    const heading = label => html.search(new RegExp(`<h2[^>]*>\\s*${label}\\s*</h2>`));
    const paragraph = label => {
        const at = heading(label);
        const m = at < 0 ? null : /<p class="govuk-body">([\s\S]*?)<\/p>/.exec(html.slice(at));
        return m ? plain(m[1]) || null : null;
    };
    const closesAt = plain(/<strong>Competition closes:<\/strong>([\s\S]*?)<\/li>/.exec(html)?.[1] ?? '') || null;
    return {
        description: wysiwyg(html, heading('Description')), descriptionFormat: 'html', descriptionUrl: data.url,
        fundingType: paragraph('Funding type'), projectSize: paragraph('Project size'), closesAt,
    };
}

/**
 * The Innovation Funding Service's competition search (docs/sources.md § innovate-uk), keyless HTML: every open and
 * opening-soon Innovate UK competition, ten a page. It has no API, so the reader takes the listing's markup (the
 * competition's link, its short description, its eligibility, its status heading and its dates) and, as the second read,
 * each competition's overview page. All text is kept as published, never interpreted. The pages are public under the Open
 * Government Licence v3.0 (the footer's statement); a read asks for a page at a time, paced.
 *
 * Class `innovate-uk.competition`. Key `<id>:<FNV-1a of status, open and close date>`: a moved deadline is a new record.
 */
export default {
    id: 'innovate-uk',
    describe: 'Innovate UK competitions (Innovation Funding Service search): open and opening-soon competitions with dates, eligibility and funding type; keyless HTML',
    classes: ['innovate-uk.competition'],
    terms: 'innovate-uk',
    needs: [],
    optional: [],
    minEvery: '6h',
    rate: { by: 'innovate-uk', limits: [{ per: '1m', max: 20 }] },
    params: {},
    detail: {
        fields: ['fundingType', 'projectSize', 'closesAt'],
        rate: { per: '1m', max: 20 },
        wants: (data, today) => data.closes == null || data.closes >= today,
        requests: data => [{ url: data.url, headers: { accept: 'text/html' } }],
        parse: (data, responses) => competitionDetail(bodyOf(responses[0]), data),
    },
    requests() {
        return [page(0)];
    },
    more(_params, responses) {
        const pages = Math.min(Math.ceil(listedCount(bodyOf(responses[0])) / PAGE_SIZE), MAX_PAGES);
        return Array.from({ length: Math.max(pages - 1, 0) }, (_, i) => page(i + 1));
    },
    parse(_params, responses) {
        const records = [], seen = new Set();
        let count = null;
        for (const response of responses) {
            const html = bodyOf(response);
            if (!/<h1[^>]*>\s*Innovation competitions\s*<\/h1>/.test(html)) throw new Error('innovate-uk: not the competition search');
            count ??= listedCount(html);
            const list = html.slice(Math.max(html.indexOf('<ul class="govuk-list">'), 0));
            for (const block of list.split(/<li>\s*(?=<h2)/).slice(1)) {
                const link = /<a class="govuk-link"\s+href="(\/competition\/(\d+)\/overview\/[0-9a-f-]+)">([\s\S]*?)<\/a>/.exec(block);
                if (!link || seen.has(link[2])) continue;
                const id = link[2], title = plain(link[3]);
                const after = block.slice(block.indexOf('</h2>'));
                const summary = wysiwyg(after, 0);
                const eligibility = wysiwyg(after, after.indexOf('>Eligibility</h3>'));
                const status = plain(/<h3[^>]*>\s*((?:Open now|Opening soon|Closing soon)[^<]*)<\/h3>/.exec(block)?.[1] ?? '') || null;
                const dates = Object.fromEntries([...block.matchAll(/<dt>\s*([A-Za-z]+):\s*<\/dt>\s*<dd[^>]*>([^<]*)<\/dd>/g)].map(m => [m[1], day(m[2])]));
                const opens = dates.Opens ?? dates.Opened ?? null, closes = dates.Closes ?? null;
                if (!opens) continue;
                seen.add(id);
                records.push({
                    key: `${id}:${fnv32([status, opens, closes].join('\u001f'))}`,
                    class: 'innovate-uk.competition',
                    at: opens,
                    title: clip(`Innovate UK: ${title}${status ? ` (${status})` : ''}, opens ${opens}${closes ? `, closes ${closes}` : ''}`, 300),
                    about: `innovate-uk:${id}`,
                    data: { id, title, status, opens, closes, summary, eligibility, url: SITE + link[1] },
                });
            }
        }
        if (!count) return { records, empty: true };
        return seen.size < count ? { records, gap: { state: 'not_observed', reason: `the listing counted ${count} competitions and its pages showed ${seen.size}` } } : records;
    },
};
