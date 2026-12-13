import { bodyOf, clip, decodeEntities, fnv32, MONTHS, plain, ymd } from './text.js';

const SITE = 'https://www.sbir.gov';
/** The listing shows ten topics a page and has no larger page; a read takes at most this many pages. */
const PAGE_SIZE = 10;
const MAX_PAGES = 60;

/** The department codes the listing filters by (`agency[<code>]=<code>`), as its own form names them. */
export const AGENCIES = ['USDA', 'DOC', 'DOD', 'ED', 'DOE', 'HHS', 'DHS', 'DOI', 'DOT', 'EPA', 'NASA', 'NSF', 'NRC', 'SBA'];

const listing = (agency, page) => `${SITE}/topics?status=Open${agency ? `&agency%5B${agency}%5D=${agency}` : ''}${page ? `&page=${page}` : ''}`;
/** "October 7, 2026" → 2026-10-07, or null. */
function day(text) {
    const m = /^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/.exec(plain(text ?? ''));
    const month = m ? MONTHS.indexOf(m[1]) + 1 : 0;
    return month ? ymd(m[3], month, m[2]) : null;
}
/** The value printed after a bold label in a topic's date line (`<b>Open Date:</b> October 28, 2026`). */
const dated = (block, label) => day(new RegExp(`<b>${label}:</b>\\s*([^<]+)`).exec(block)?.[1]?.replace(/&nbsp;/g, ' '));
/** The number of topics the listing says it holds ("Showing 1-10 of 306 results"). */
export const listedCount = html => Number(/Showing \d+-\d+ of (\d+) results/.exec(html)?.[1] ?? 0);

/** A topic page's bold-labelled line (`<strong>Topic Number:</strong> DON27BZ01-NV001</p>`). */
const labelled = (html, label) => decodeEntities(new RegExp(`<strong>${label}:</strong>\\s*([^<]*)`).exec(html)?.[1] ?? '').trim() || null;

/**
 * A topic's page (https://www.sbir.gov/topics/<node>): the description is the text of the div after its "Description"
 * heading, kept as the agency wrote it (paragraphs and all; only the markup's entities are decoded), with the topic and
 * solicitation numbers the listing does not show. No description section gives `description: null`.
 */
export function topicDetail(html, url) {
    if (!/id="main-content"/.test(html) || !/<h1[^>]*>Topic<\/h1>/.test(html)) throw new Error('sbir-gov-topics: not a topic page');
    const heading = html.search(/<h2[^>]*>\s*<span[^>]*>Description<\/span>\s*<\/h2>/);
    const open = heading < 0 ? -1 : html.indexOf('<div class="pre-form-wrapped usa-prose">', heading);
    const close = open < 0 ? -1 : html.indexOf('</div>', open);
    const description = close < 0 ? '' : decodeEntities(html.slice(open + '<div class="pre-form-wrapped usa-prose">'.length, close)).trim();
    return { description: description || null, descriptionFormat: 'text', descriptionUrl: url, topicNumber: labelled(html, 'Topic Number'), solicitation: labelled(html, 'Solicitation Number') };
}

/**
 * SBIR.gov's topics listing (docs/sources.md § sbir-gov-topics), keyless HTML: the open SBIR and STTR topics of one
 * department (`agency`: DOD, HHS, DOE, NASA, USDA …), ten a page. SBIR.gov's JSON API (api.www.sbir.gov) answered 403 and
 * its page says it is "undergoing maintenance" (read 2026-11-03), so the reader takes the listing: one request, then
 * one `more` round for the other pages the count names. The listing does not order topics of one date the same way on
 * every page (on 2026-11-03 its 31 pages of all agencies held 245 of the 306 topics it counted), so a script reads one
 * department a source, and a read that saw fewer topics than the count says so as a gap (`not_observed`). The page is
 * markup, read by its structure; a topic's text is kept as written, never interpreted.
 *
 * Class `sbir.topic`. Key `<node>:<FNV-1a of status, release, open, close and title>`: a moved date is a new record.
 */
export default {
    id: 'sbir-gov-topics',
    describe: 'SBIR.gov topics listing: the open SBIR/STTR topics of one department (DOD, HHS, DOE, NASA …), with release, open and close dates; keyless',
    classes: ['sbir.topic'],
    terms: 'sbir-gov',
    needs: [],
    optional: [],
    minEvery: '6h',
    rate: { by: 'sbir-gov', limits: [{ per: '1m', max: 30 }] },
    params: { agency: [...AGENCIES, null] },
    /**
     * The second read of a topic (docs/capital.md § topics' full text): its page, for each topic still open. The listing
     * cuts a summary at about 250 characters; the page holds the topic as the agency published it.
     */
    detail: {
        fields: ['topicNumber', 'solicitation'],
        rate: { per: '1m', max: 30 },
        wants: (data, today) => data.closes == null || data.closes >= today,
        requests: data => [{ url: data.url, headers: { accept: 'text/html' } }],
        parse: (data, responses) => topicDetail(bodyOf(responses[0]), data.url),
    },
    requests({ agency }) {
        return [{ url: listing(agency, 0), headers: { accept: 'text/html' } }];
    },
    more({ agency }, responses) {
        const count = listedCount(bodyOf(responses[0]));
        const pages = Math.min(Math.ceil(count / PAGE_SIZE), MAX_PAGES);
        return Array.from({ length: Math.max(pages - 1, 0) }, (_, i) => ({ url: listing(agency, i + 1), headers: { accept: 'text/html' } }));
    },
    parse(_params, responses) {
        const records = [], seen = new Set();
        let count = null;
        for (const response of responses) {
            const html = bodyOf(response);
            count ??= listedCount(html);
            if (!/id="search-results-hits"/.test(html)) {
                if (/id="topics-search"/.test(html) && !listedCount(html)) continue;
                throw new Error('sbir-gov-topics: not a topics listing');
            }
            const hits = html.slice(html.indexOf('id="search-results-hits"'));
            for (const block of hits.split(/<h3 class="margin-top-2[^"]*">/).slice(1)) {
                const link = /^<a href="\/topics\/(\d+)">([\s\S]*?)<\/a>/.exec(block);
                if (!link || seen.has(link[1])) continue;
                seen.add(link[1]);
                const node = link[1], title = plain(link[2]);
                const status = plain(/<span class="[^"]*radius-sm[^"]*">([^<]*)<\/span>/.exec(block)?.[1] ?? '') || null;
                const released = dated(block, 'Release Date'), opens = dated(block, 'Open Date'), closes = dated(block, 'Close Date');
                const agency = /alt="Seal of the Agency: ([^"]+)"/.exec(block)?.[1] ?? null;
                const summary = /<p class="measure-6">([\s\S]*?)<\/p>/.exec(block)?.[1];
                const tags = [...(block.split('Tagged as:')[1] ?? '').matchAll(/<p class="[^"]*radius-sm[^"]*">([^<]*)<\/p>/g)].map(m => decodeEntities(m[1]).trim()).filter(Boolean);
                const at = released ?? opens;
                if (!at) continue;
                records.push({
                    key: `${node}:${fnv32([status, released, opens, closes, title].join('\u001f'))}`,
                    class: 'sbir.topic',
                    at,
                    title: clip(`${agency ?? 'SBIR'}: ${title}${opens ? `, opens ${opens}` : ''}${closes ? `, closes ${closes}` : ''}`, 300),
                    about: `sbir:${node}`,
                    data: {
                        node,
                        title,
                        agency,
                        status,
                        tags,
                        released,
                        opens,
                        closes,
                        summary: summary ? clip(plain(summary), 500) : null,
                        url: `${SITE}/topics/${node}`,
                    },
                });
            }
        }
        if (!count) return { records, empty: true };
        return seen.size < count ? { records, gap: { state: 'not_observed', reason: `the listing counted ${count} topics and its pages showed ${seen.size}` } } : records;
    },
};
