import { bodyOf, clip, decodeEntities, fnv32, MONTHS, plain, ymd } from './text.js';
import { elements, textOf } from './rss.js';

const SITE = 'https://www.nsf.gov';
/** NSF's two feeds of funding documents: the newest program announcements, and the opportunities due within 30 days. */
const ANNOUNCEMENTS = `${SITE}/rss/rss_www_funding_pgm_annc_inf.xml`;
const UPCOMING = `${SITE}/rss/rss_www_funding-upcoming/rss.xml`;
/** The most solicitation pages one read asks for, after the named ones. */
const MAX_PAGES = 40;
const NUMBER = /^NSF (\d{2})-(\d{3})$/;

const page = url => ({ url, headers: { accept: 'text/html' } });
const feed = url => ({ url, headers: { accept: 'application/rss+xml, application/xml' } });
const odsKey = number => {
    const m = NUMBER.exec(number);
    if (!m) throw new Error(`nsf-solicitations: a document is "NSF YY-NNN", not ${JSON.stringify(number)}`);
    return `nsf${m[1]}${m[2]}`;
};
const isFeed = response => /^\s*(<\?xml[^>]*>\s*)?<rss[\s>]/.test(String(response?.text ?? ''));

/** "May 22, 2026" → 2026-05-22 when the whole text is one day, else null. */
function day(text) {
    const m = /^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/.exec(text.trim());
    const month = m ? MONTHS.indexOf(m[1]) + 1 : 0;
    return month ? ymd(m[3], month, m[2]) : null;
}
/** A fragment of the solicitation page as lines of text: each paragraph, list item and quote its own line. */
const lines = html => decodeEntities(html.replace(/<(?:\/p|br\s*\/?|\/blockquote|\/li|\/h\d)\s*>/gi, '\n').replace(/<[^>]*>/g, ' ')).split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
const numbersIn = html => [...(html ?? '').matchAll(/>\s*NSF\s(\d{2}-\d{3})\s*</g)].map(m => `NSF ${m[1]}`);

/**
 * A solicitation's page (`/funding/opportunities/<program>/nsf<YY>-<NNN>/solicitation`), read by its markup: the title
 * line, the document history (posted, replaces, replaced by), the status banner, the due-date block under the title
 * (every line as NSF prints it, and the lines that are one day), the CFDA numbers and the program synopsis (HTML as
 * published). A page that is not a solicitation gives null.
 */
export function solicitation(html, url) {
    const h1 = /<h1[^>]*class="solicitation__title"[^>]*>\s*NSF (\d{2}-\d{3}):\s*<span[^>]*>([\s\S]*?)<\/span>/.exec(html);
    if (!h1) return null;
    const number = `NSF ${h1[1]}`, title = plain(h1[2]);
    const history = /<ul class="document-info__document-history">([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? '';
    const entry = label => new RegExp(`document-info_label">\\s*${label}:\\s*</span>([\\s\\S]*?)</li>`).exec(history)?.[1];
    const posted = day(plain(entry('Posted') ?? ''));
    const status = plain(/<h2 class="usa-alert__heading">\s*([^<]*?)\s*<\/h2>/.exec(html)?.[1] ?? '') || null;
    // The due dates sit between the title table and the table of contents, behind a paragraph that names them
    // ("Full Proposal Deadline(s)", "Application Deadline(s)"). A solicitation with none accepts proposals at any time.
    const from = html.search(/<p>\s*<strong>[^<]*Deadline\(s\)<\/strong>/);
    const end = from < 0 ? -1 : html.slice(from).search(/<nav|<h3/);
    const deadlineLines = from < 0 ? [] : lines(end < 0 ? html.slice(from) : html.slice(from, from + end));
    const deadlines = deadlineLines.map(day).filter(Boolean);
    const cfda = [...(/Catalog of Federal Domestic Assistance[^<]*(?:<[^>]*>[^<]*)*?:?<\/strong>:?[\s\S]*?<ul>([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? '').matchAll(/<li>\s*(\d{2}\.\d{3})/g)].map(m => m[1]);
    const synopsis = /Synopsis of Program:?<\/strong>:?[\s\S]*?<blockquote>([\s\S]*?)<\/blockquote>/.exec(html)?.[1]?.trim() ?? null;
    return {
        number, title, posted, status, deadlines, deadlineText: deadlineLines.length ? deadlineLines.join('\n') : null,
        replaces: numbersIn(entry('Replaces')), replacedBy: numbersIn(entry('Replaced by')), cfda, synopsis, url: /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1] ?? url ?? null,
    };
}

/**
 * NSF's funding documents (docs/sources.md § nsf-solicitations; docs/capital.md § NSF's own solicitations): the
 * solicitations nsf.gov publishes, which Grants.gov does not hold for the SBIR/STTR programs (NSF 26-510 is on nsf.gov and
 * Research.gov). Keyless HTML and RSS, the pages robots.txt allows (the funding search, `/funding/opportunities?*`, and
 * its CSV export are disallowed and behind a bot challenge, and this reader does not use them).
 *
 * It reads three things: the program-announcements feed and the due-dates feed, which list solicitations by link, and the
 * `documents` named in the params ("NSF 26-510"), which a feed may not list. Each solicitation is one page read, paced.
 * The words are kept as published and never interpreted; whether a solicitation fits is the matcher's judgment.
 *
 * Class `nsf.solicitation`. Subject `nsf:<YY-NNN>`. Key `<YY-NNN>:<FNV-1a of status, posted day, due-date lines and
 * replacing document>`: a moved deadline, a new status or a replacing document is a new record.
 */
export default {
    id: 'nsf-solicitations',
    describe: 'NSF solicitations (nsf.gov funding documents): number, title, posted day, due dates as printed, status, the program synopsis; keyless HTML and RSS',
    classes: ['nsf.solicitation'],
    terms: 'nsf-solicitations',
    needs: [],
    optional: [],
    minEvery: '6h',
    rate: { by: 'nsf-solicitations', limits: [{ per: '1m', max: 20 }] },
    params: { documents: 'string[]?' },
    requests(params) {
        return [feed(ANNOUNCEMENTS), feed(UPCOMING), ...(params.documents ?? []).map(d => page(`${SITE}/publications/pub_summ.jsp?ods_key=${odsKey(d)}`))];
    },
    more(params, responses) {
        const named = new Set((params.documents ?? []).map(d => odsKey(d)));
        const urls = new Map();
        for (const response of responses.filter(isFeed)) {
            for (const item of elements(bodyOf(response), 'item')) {
                const link = textOf(elements(item.inner ?? '', 'link')[0]?.inner);
                const m = /^https:\/\/www\.nsf\.gov(\/funding\/opportunities\/[^?#]*\/nsf(\d{2})-(\d{3}))(?:\/solicitation)?$/.exec(link ?? '');
                // The due-dates feed links the program page, whose twin under /solicitation is the document.
                if (m && !named.has(`nsf${m[2]}${m[3]}`)) urls.set(`${SITE}${m[1]}/solicitation`, true);
            }
        }
        return [...urls.keys()].slice(0, MAX_PAGES).map(page);
    },
    parse(_params, responses) {
        const records = [], seen = new Set();
        let unread = 0;
        for (const response of responses) {
            const body = bodyOf(response);
            if (isFeed(response)) {
                if (!/<channel[\s>]/.test(body)) throw new Error('nsf-solicitations: not an NSF feed');
                continue;
            }
            const s = solicitation(body, response.url);
            if (!s?.posted) { unread++; continue; }
            if (seen.has(s.number)) continue;
            seen.add(s.number);
            const short = s.number.slice(4), closes = s.deadlines.length ? [...s.deadlines].sort().at(-1) : null;
            records.push({
                key: `${short}:${fnv32([s.status, s.posted, s.deadlineText, s.replacedBy.join(',')].join('\u001f'))}`,
                class: 'nsf.solicitation',
                at: s.posted,
                title: clip(`${s.number}: ${s.title}${s.status ? ` (${s.status})` : ''}${closes ? `, last listed due date ${closes}` : ''}`, 300),
                about: `nsf:${short}`,
                data: {
                    number: s.number, title: s.title, status: s.status, posted: s.posted, opens: s.posted, closes,
                    deadlines: s.deadlines, deadlineText: s.deadlineText, replaces: s.replaces, replacedBy: s.replacedBy, cfda: s.cfda,
                    description: s.synopsis, descriptionFormat: s.synopsis ? 'html' : null, descriptionUrl: s.url, url: s.url,
                },
            });
        }
        return unread ? { records, gap: { state: 'not_observed', reason: `${unread} pages were not solicitations with a posted day` } } : records;
    },
};
