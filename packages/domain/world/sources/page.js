/**
 * Helpers of the page adapters (docs/sources.md § page adapters): an adapter with `reader: "page"` names pages, a
 * browser renders them on a host (or a VM, or a phone), and `extract` reads the rendered HTML with strings and
 * regular expressions, never a DOM. A page is `{ url, status, html, at }`: `at` is when the browser read it (the
 * runtime's clock; an adapter reads none).
 */
import { pathOf } from './text.js';

/** The walls met so far (docs/stores.md § 2): a rendered page that is one of these holds no listings. */
export const WALLS = [
    [/<title>[^<]*captcha[^<]*<\/title>|CAPTCHA Verification/i, 'captcha'],
    [/x5secdata|punish\?x5|_____tmd_____|baxia-dialog/i, "Alibaba's baxia"],
    [/Access to this page has been denied/i, 'perimeterx'],
    [/cf-browser-verification|<title>Just a moment\.\.\.<\/title>/i, 'cloudflare'],
];

/** The rendered HTML of a page, or a thrown error when the site refused or the page is a wall. */
export function pageHtml(page, id) {
    if (!page || typeof page.html !== 'string') throw new Error(`${id}: a page without its HTML`);
    if (page.status != null && (page.status < 200 || page.status > 299)) throw new Error(`${id}: ${pathOf(page.url)} answered HTTP ${page.status}`);
    const wall = WALLS.find(([re]) => re.test(page.html));
    if (wall) throw new Error(`${id}: ${pathOf(page.url)} is a wall (${wall[1]}), not the page`);
    return page.html;
}

/** When the page was read, an ISO time: an observation of a page is dated by its read. */
export function readAt(page, id) {
    const t = page?.at ?? page?.headers?.date;
    const ms = typeof t === 'string' ? Date.parse(t) : NaN;
    if (!Number.isFinite(ms)) throw new Error(`${id}: the page has no read time`);
    return new Date(ms).toISOString();
}

/** The entities a store page writes in attributes. */
export const attr = t => String(t).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/** A price as a number ("1,299.00" → 1299), or null. */
export function price(text) {
    const m = /\d[\d,]*(?:\.\d+)?/.exec(String(text ?? ''));
    if (!m) return null;
    const n = Number(m[0].replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
}

/** A word a page path takes (a store id, a subdomain, a handle, a city slug), checked so a param cannot walk the URL. */
export function word(value, re, id, name) {
    if (typeof value !== 'string' || !re.test(value)) throw new Error(`${id}: ${name} is ${re}, not ${JSON.stringify(value)}`);
    return value;
}
