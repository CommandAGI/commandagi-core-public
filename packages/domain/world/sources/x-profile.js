import { plain } from './text.js';
import { pageHtml, word } from './page.js';

/**
 * One X account's posts from its profile page, logged out (`x.com/<handle>`), as a browser renders it (docs/sources.md
 * § x-profile). A page adapter. **Unverified:** the parser is written to the structure X's web app renders (each post
 * an `<article data-testid="tweet">` with a link to `/<handle>/status/<id>` around a `<time datetime>`, and its text in
 * `data-testid="tweetText"`), tested on a synthetic page of that shape. X's terms forbid crawling or scraping without
 * its written consent (`packages/domain/world/terms/x.js`), so no page was read to make a fixture, and the monitors keep
 * this source commented out. A logged-out reader may be shown no posts at all: that reads as no records.
 *
 * Only the account's own posts are records (a repost of another account links to that account's status). Key
 * `x:<post id>`, the same key `x-api` gives, so the two paths of one post keep one record.
 */
const HANDLE = /^[A-Za-z0-9_]{1,15}$/;
const ARTICLE = /<article\b[^>]*data-testid="tweet"[^>]*>([\s\S]*?)<\/article>/g;

export default {
    id: 'x-profile',
    describe: "An X account's posts from its logged-out profile page, read in a browser (a page adapter; unverified)",
    terms: 'x',
    classes: ['x.post'],
    needs: [],
    optional: [],
    minEvery: '15m',
    reader: 'page',
    params: { handle: 'string' },
    pages({ handle }) {
        word(handle, HANDLE, 'x-profile', 'handle');
        return [{ url: `https://x.com/${handle}`, waitMs: 10000 }];
    },
    extract({ handle }, pages) {
        const records = new Map();
        const own = new RegExp(`href="/${handle}/status/(\\d{1,25})"[^>]*>\\s*<time[^>]*datetime="([^"]+)"`, 'i');
        for (const page of pages) {
            const html = pageHtml(page, 'x-profile');
            for (const [, inner] of html.matchAll(ARTICLE)) {
                const m = own.exec(inner);
                if (!m) continue;
                const [, id, created] = m;
                if (!Number.isFinite(Date.parse(created))) continue;
                const text = plain(/data-testid="tweetText"[^>]*>([\s\S]*?)<\/div>/.exec(inner)?.[1] ?? '');
                records.set(id, {
                    key: `x:${id}`, class: 'x.post', at: new Date(Date.parse(created)).toISOString(),
                    title: `@${handle}: ${(text || '(no text)').slice(0, 200)}`,
                    about: `x:@${handle.toLowerCase()}`,
                    data: { handle: handle.toLowerCase(), id, text, url: `https://x.com/${handle}/status/${id}`, created: new Date(Date.parse(created)).toISOString(), lang: null, replies: null, reposts: null, likes: null },
                });
            }
        }
        return [...records.values()];
    },
};
