import { blocks, bodyOf, clip, decodeEntities, fnv32, MONTHS, plain, tagText, ymd } from './text.js';
import { feedDate } from './rss.js';

const RSS = 'https://www.defense.gov/DesktopModules/ArticleCS/RSS.ashx?ContentType=400&Site=945&max=10';
/** A read takes at most this many announcement pages: the ones after `since`, oldest first. */
const PAGES_A_READ = 3;
const ARTICLE = /\/News\/Contracts\/Contract\/Article\/(\d+)\//;
/** The words after the contractor and its place: "has been awarded", "is being awarded", "are sharing" … */
const VERB = /\s(?:is|are|was|were|has|have)\s(?:been\s|being\s)?(?:awarded|sharing|added|issued|selected|modified|receiving|granted)\b|\s(?:received|receives|wins|won)\s/;
/** A contract number in parentheses: letters and digits, often with dashes; a modification number (P00056) is not one. */
const NUMBER = /\(([A-Z0-9][A-Z0-9-]{6,}\d)(?=[,)])/g;
const MONTH_WORDS = { Jan: 1, Feb: 2, March: 3, Mar: 3, April: 4, Apr: 4, May: 5, June: 6, Jun: 6, July: 7, Jul: 7, Aug: 8, Sept: 9, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };

/** "Oct. 9, 2026", "Sept. 30, 2026", "October 9, 2026" → YYYY-MM-DD, or null. */
export function announcedDay(text) {
    const m = /\b([A-Z][a-z]+)\.?\s+(\d{1,2}),\s+(\d{4})\b/.exec(String(text ?? ''));
    if (!m) return null;
    const month = MONTH_WORDS[m[1]] ?? MONTHS.indexOf(m[1]) + 1;
    return month ? ymd(m[3], month, Number(m[2])) : null;
}

const articleOf = url => ARTICLE.exec(String(url))?.[1] ?? null;
const isFeed = text => /^\s*(<\?xml[^>]*>\s*)?<rss\b/.test(text);

/** The RSS items: `{ article, url, title, published }`, newest first as the feed lists them. */
function items(xml) {
    return blocks(xml, 'item').map(item => {
        const url = tagText(item, 'link');
        const published = feedDate(tagText(item, 'pubDate'));
        return { article: articleOf(url), url, title: tagText(item, 'title'), published };
    }).filter(i => i.article && i.published);
}

/** One paragraph of an announcement as a `defense.contract` record's data, or null for a heading or a footnote. */
function contractOf(text, section) {
    if (!/\$\d/.test(text) && !/^(UPDATE|CORRECTION):/i.test(text)) return null;
    const kind = /^UPDATE:/i.test(text) ? 'update' : /^CORRECTION:/i.test(text) ? 'correction' : 'award';
    const body = text.replace(/^(UPDATE|CORRECTION):\s*/i, '');
    const verb = VERB.exec(body);
    const who = kind === 'award' && verb ? body.slice(0, verb.index).replace(/,\s*$/, '').trim() : null;
    const dollars = /\$([\d,]+(?:\.\d+)?)/.exec(body);
    const numbers = [...new Set([...body.matchAll(NUMBER)].map(m => m[1]).filter(n => !/^[PA]\d{5}$/.test(n)))];
    const activity = /(?:^|\.\s+)([^.]*?(?:\.[^.\s][^.]*?)*?),?\s+(?:is|are) the contracting activit(?:y|ies)/.exec(body)?.[1]?.trim() ?? null;
    const awarded = /\(Awarded(?: on)? ([^)]+)\)/i.exec(body)?.[1] ?? null;
    return {
        section,
        kind,
        contractor: who,
        smallBusiness: /\*/.test(who ?? body.slice(0, verb?.index ?? 200)),
        amount: dollars ? Number(dollars[1].replace(/,/g, '')) : null,
        currency: 'USD',
        contracts: numbers,
        activity: clip(activity, 300),
        awardedOn: awarded ? announcedDay(awarded) : null,
        text: clip(text, 3000),
    };
}

/** The `defense.contract` records of one announcement page. */
function contracts(html, url, sections) {
    const day = announcedDay(tagText(html, 'title'));
    if (!day) throw new Error('defense-contracts: an announcement page without its "Contracts for <day>" title');
    const start = html.indexOf('<div class="body">');
    if (start < 0) throw new Error('defense-contracts: an announcement page without its body');
    // The page's own address (og:url) names its article; the request's address is the fallback.
    const own = /<meta property=['"]og:url['"] content=['"]([^'"]+)/.exec(html)?.[1];
    const page = own ?? url;
    const article = articleOf(page);
    if (!article) throw new Error('defense-contracts: an announcement page whose address names no article');
    const out = [];
    let section = null, n = 0;
    for (const p of blocks(html.slice(start), 'p')) {
        const text = plain(p);
        if (!text) continue;
        // A section heading is a short line in capitals (AIR FORCE, DEFENSE LOGISTICS AGENCY).
        if (text.length < 80 && text === text.toUpperCase() && /[A-Z]/.test(text) && !/\$/.test(text)) { section = text; continue; }
        const data = contractOf(text, section);
        n++;
        if (!data || (sections?.length && !sections.includes(section))) continue;
        out.push({
            key: `dod:${article}:${n}:${fnv32(text)}`,
            class: 'defense.contract',
            at: day,
            title: clip(`${section ?? 'DoD'}: ${data.kind === 'award' ? data.contractor ?? '(contractor not read)' : data.kind.toUpperCase()}${data.amount !== null ? `, $${data.amount.toLocaleString('en-US')}` : ''}${data.contracts[0] ? ` (${data.contracts[0]})` : ''}`, 300),
            about: `agency:dod:${(section ?? 'dod').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`,
            data: { announcement: Number(article), day, ...data, url: page },
        });
    }
    return out;
}

/**
 * The Department of War's (Defense's) daily contract announcements (keyless; docs/sources.md § defense-contracts):
 * every contract of $7.5 million or more, announced each business day at 5 p.m. Eastern. `requests` reads the
 * contracts RSS (one `defense.announcement` per day: its link and time). With `articles` (absent: true), `more` names
 * the announcement pages after `since` (the newest on a first read; at most three a read), and each paragraph that
 * names an amount is a `defense.contract` record: its section (ARMY, NAVY, DEFENSE LOGISTICS AGENCY …), contractor
 * and place as printed, the first amount, the contract numbers, the contracting activity, and the text. `sections`
 * keeps those sections. UPDATE and CORRECTION paragraphs are their own kinds.
 *
 * Key `dod:<article>:<paragraph>:<FNV-1a of its text>`. The page is parsed with regular expressions over its
 * paragraphs; the contractor is the text before the verb ("has been awarded"), so an unusual sentence leaves it null.
 * On 2026-10-13 the site's CDN refused the announcement pages (HTTP 403) to this reader's user agent and served them
 * to a browser's; the RSS answered both.
 */
export default {
    id: 'defense-contracts',
    describe: 'Department of War (defense.gov) daily contract announcements: the RSS, and each announcement page\'s contracts; keyless',
    classes: ['defense.announcement', 'defense.contract'],
    terms: 'defense-gov',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { articles: 'boolean?', sections: 'string[]?' },
    requests() {
        return [{ url: RSS, headers: { accept: 'application/rss+xml, text/xml' } }];
    },
    more({ articles }, responses, { since } = {}) {
        if (articles === false) return [];
        const feed = responses.find(r => r.status >= 200 && r.status < 300 && isFeed(r.text ?? ''));
        if (!feed) return [];
        const listed = items(feed.text);
        const after = since ? listed.filter(i => i.published > since).reverse().slice(0, PAGES_A_READ) : listed.slice(0, 1);
        return after.map(i => ({ url: i.url, headers: { accept: 'text/html' } }));
    },
    parse({ sections }, responses) {
        const records = [];
        for (const response of responses) {
            const text = bodyOf(response);
            if (isFeed(text)) {
                for (const i of items(text)) records.push({
                    key: `dod:${i.article}`,
                    class: 'defense.announcement',
                    at: i.published,
                    title: clip(decodeEntities(i.title ?? `Contracts, announcement ${i.article}`), 300),
                    about: 'agency:dod',
                    data: { announcement: Number(i.article), day: announcedDay(i.title), url: i.url, published: i.published },
                    quality: { clock: { sd: 500 } },
                });
                continue;
            }
            records.push(...contracts(text, response.url, sections));
        }
        return records;
    },
};
