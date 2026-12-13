import { decodeEntities } from './text.js';
import { pageHtml } from './page.js';

/**
 * The person's own X bookmarks, read from `x.com/i/bookmarks` in the person's own signed-in browser on a host
 * (docs/sources.md § x-bookmarks). A page adapter that scrolls: the read opens the list, reads the posts it shows,
 * turns the mouse wheel and reads again, until the list passes the window or ends. Read only: the browse sends only
 * open, read, scroll and close (../protocols/read-only-browse.js); a click or a key is refused by the driver.
 *
 * `signedIn`: it reads the person's own account, so a browser read needs the person's saved profile and the person's
 * standing grant to the script on the browser's unit (docs/scripts.md § approaches). The X API path is
 * `x-bookmarks-api`; both key a bookmark `x-bookmark:<post id>`, so a bookmark read by both is one record.
 *
 * The list is in bookmark order and shows no bookmark time, so a post's own date stands in for it (`at`). A post
 * bookmarked late may be old, so the window ends at the first run of `run` posts (absent 3) dated before `from` (a
 * day; absent: `since` less `overlapDays`, absent 7; neither: the whole list, to `maxScrolls` wheel turns).
 *
 * The structure read (each `<article data-testid="tweet">`): the post's own link `/<handle>/status/<id>` around its
 * `<time datetime>`; the author's name before `@<handle>` in `data-testid="User-Name"`; the text of each
 * `data-testid="tweetText"` (one before the second author line is the post's, the others its quoted posts');
 * `tweet-text-show-more-link` (X cut
 * the text); `tweetPhoto` and `<video poster>` in document order; the `t.co` links (in the text: their text and
 * address; elsewhere a card: `card <address> <aria-label>`); the other posts' status links it holds. Unverified on a
 * live page: tested on a page made from the shape of a by-hand read (docs/research/x-bookmarks-harvest.md).
 */
export const BOOKMARKS_URL = 'https://x.com/i/bookmarks';
export const PICK = 'article[data-testid="tweet"]';
const ARTICLE = /<article\b[^>]*data-testid="tweet"[^>]*>([\s\S]*?)<\/article>/g;
const OWN = /href="\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,25})"[^>]*>\s*<time\b[^>]*datetime="([^"]+)"/;
const TEXT = /<div\b[^>]*data-testid="tweetText"[^>]*>([\s\S]*?)<\/div>/g;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const attrOf = (tag, name) => {
    const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
    return m ? decodeEntities(m[1]) : null;
};

/** The text of an HTML piece as a reader sees it: tags removed, a line break kept, an emoji image as its alt text. */
function textOf(html) {
    return decodeEntities(html.replace(/<br\s*\/?>/gi, '\n').replace(/<img\b[^>]*>/gi, tag => attrOf(tag, 'alt') ?? '').replace(/<[^>]*>/g, ''));
}

/** One article's post, or null when it holds no post link around a time (an ad, a "show more" row). */
export function articlePost(inner) {
    const own = OWN.exec(inner);
    if (!own) return null;
    const [, handle, id, datetime] = own;
    const ms = Date.parse(datetime);
    if (!Number.isFinite(ms)) return null;
    const texts = [...inner.matchAll(TEXT)];
    const inText = at => texts.some(t => at >= t.index && at < t.index + t[0].length);
    const userAt = inner.indexOf('data-testid="User-Name"');
    // A quoted post starts at its own author line: a text before the second one is the post's, the rest are quoted.
    const quoteAt = userAt < 0 ? -1 : inner.indexOf('data-testid="User-Name"', userAt + 1);
    const mine = texts.filter(t => quoteAt < 0 || t.index < quoteAt).slice(0, 1);
    const quotes = texts.filter(t => !mine.includes(t));
    const nameEnd = userAt < 0 ? -1 : inner.indexOf(`@${handle}`, userAt);
    const name = nameEnd < 0 ? '' : textOf(inner.slice(inner.indexOf('>', userAt) + 1, nameEnd));
    const urls = [...inner.matchAll(/<a\b[^>]*href="(https:\/\/t\.co\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map(m => {
        const href = decodeEntities(m[1]);
        return inText(m.index) ? `${textOf(m[2])} ${href}` : `card ${href} ${attrOf(m[0].slice(0, m[0].indexOf('>') + 1), 'aria-label') ?? ''}`;
    });
    const media = [];
    for (const m of inner.matchAll(/data-testid="tweetPhoto"|<video\b[^>]*>/g)) {
        if (m[0].startsWith('<video')) { media.push({ alt: attrOf(m[0], 'aria-label'), kind: 'video', src: attrOf(m[0], 'poster') }); continue; }
        const rest = inner.slice(m.index + m[0].length);
        const next = rest.search(/data-testid="tweetPhoto"|<video\b/);
        const img = /<img\b[^>]*>/.exec(next < 0 ? rest : rest.slice(0, next))?.[0];
        media.push({ alt: img ? attrOf(img, 'alt') : null, kind: 'photo', src: img ? attrOf(img, 'src') : null });
    }
    const related = [...new Set([...inner.matchAll(/href="(\/[A-Za-z0-9_]{1,15}\/status\/\d{1,25}[^"]*)"/g)].map(m => decodeEntities(m[1])))].filter(h => !h.includes(`/status/${id}`));
    return {
        id, url: `https://x.com/${handle}/status/${id}`, handle, name, date: new Date(ms).toISOString(),
        text: mine[0] ? textOf(mine[0][1]) : '', text_truncated: inner.includes('data-testid="tweet-text-show-more-link"'),
        quoted: quotes.map(t => textOf(t[1])), urls, media, related,
    };
}

/** The posts of rendered HTML (a whole page, or the parts a scrolled read kept), each once, in list order. */
export function listedPosts(html) {
    const posts = new Map();
    for (const [, inner] of String(html).matchAll(ARTICLE)) {
        const p = articlePost(inner);
        // A post read twice keeps its first place and its last reading (an image loads after the first read).
        if (p) posts.set(p.id, p);
    }
    return [...posts.values()];
}

/** Where the window starts (ms), or null for the whole list. */
function windowStart(params, since) {
    if (params.from) return Date.parse(`${params.from}T00:00:00Z`);
    if (!since) return null;
    return Date.parse(since) - (params.overlapDays ?? 7) * 86400000;
}

/** The index of the first run of `run` posts dated before `start`, or -1. The list ends there. */
export function windowEnd(posts, start, run = 3) {
    if (start === null) return -1;
    for (let i = 0, streak = 0; i < posts.length; i++) {
        streak = Date.parse(posts[i].date) < start ? streak + 1 : 0;
        if (streak === run) return i - run + 1;
    }
    return -1;
}

export default {
    id: 'x-bookmarks',
    describe: "The person's own X bookmarks from x.com/i/bookmarks, scrolled in the person's signed-in browser on a host, read only (a page adapter; unverified live)",
    terms: 'x',
    classes: ['x.bookmark'],
    needs: [],
    optional: [],
    minEvery: '1h',
    reader: 'page',
    signedIn: true,
    params: { from: 'string?', overlapDays: 'number?', run: 'number?', maxScrolls: 'number?' },
    pages(params) {
        if (params.from !== undefined && !(DAY.test(params.from) && Number.isFinite(Date.parse(params.from)))) throw new Error(`x-bookmarks: from is a day (YYYY-MM-DD), not ${JSON.stringify(params.from)}`);
        const max = params.maxScrolls ?? 300;
        if (!(Number.isInteger(max) && max >= 0 && max <= 2000)) throw new Error('x-bookmarks: maxScrolls is a whole number from 0 to 2000');
        return [{ url: BOOKMARKS_URL, waitMs: 8000, scroll: { pick: PICK, max, deltaY: 1600, pauseMs: 1200 } }];
    },
    /** Whether a scrolled read has read enough: the list passed the window. */
    enough(params, parts, { since } = {}) {
        return windowEnd(listedPosts(parts.join('\n')), windowStart(params, since), params.run ?? 3) >= 0;
    },
    extract(params, pages, { since } = {}) {
        const html = pages.map(p => pageHtml(p, 'x-bookmarks')).join('\n');
        const posts = listedPosts(html);
        if (!posts.length) {
            if (/data-href="https:\/\/x\.com\/(i\/flow\/)?login|<title>[^<]*Log in/i.test(html)) return { records: [], gap: { state: 'access_denied', reason: 'X showed its log-in page: the browser profile is not signed in' } };
            if (html.includes('data-testid="emptyState"')) return { records: [], empty: true };
            return { records: [], gap: { state: 'not_observed', reason: 'the bookmarks page showed no posts' } };
        }
        const end = windowEnd(posts, windowStart(params, since), params.run ?? 3);
        return (end < 0 ? posts : posts.slice(0, end)).map((p, order) => ({
            key: `x-bookmark:${p.id}`, class: 'x.bookmark', at: p.date,
            title: `@${p.handle}: ${p.text.replace(/\s+/g, ' ').trim().slice(0, 200) || '(no text)'}`,
            about: `x:@${p.handle.toLowerCase()}`,
            data: { order, ...p },
        }));
    },
};
