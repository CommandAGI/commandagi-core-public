import { bodyOf, pathOf, decodeEntities, plain, clip, clockOf, fnv32 } from './text.js';
import { canonicalTag } from './news-codes.js';
import TERMS from '../terms/news.js';

/**
 * Any outlet's RSS 2.0 (and 0.91), Atom 1.0 or RSS 1.0 (RDF) feed, as `news.article` records (docs/sources.md § rss).
 * Pure string parsing, no DOM. The outlet, its country and its language are the blueprint's to say: a feed often
 * omits them, and a wrong guess would mislabel every record.
 */

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every element `name` (a qualified name, `dc:date`) in `xml`: `{ attrs, inner }`, `inner` null when self-closed. */
export function elements(xml, name) {
    const re = new RegExp(`<${esc(name)}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</${esc(name)}\\s*>)`, 'g');
    return [...xml.matchAll(re)].map(m => ({ attrs: m[1] ?? '', inner: m[2] ?? null }));
}

/** The value of attribute `name` in an element's attribute text, entities decoded, or null. */
export function attr(attrs, name) {
    const m = new RegExp(`(?:^|\\s)${esc(name)}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs ?? '');
    return m ? decodeEntities(m[1] ?? m[2]) : null;
}

/** An element's text: CDATA sections unwrapped, entities decoded, markup removed, white space collapsed; null if empty. */
export function textOf(inner) {
    if (inner == null) return null;
    const raw = inner.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_all, data) => data.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
    // Entities decoded once give the markup the feed escaped (`&lt;p&gt;`); `plain` removes it and decodes the rest.
    const text = plain(decodeEntities(raw));
    return text === '' ? null : text;
}

const first = (xml, ...names) => {
    for (const name of names) for (const el of elements(xml, name)) { const t = textOf(el.inner); if (t) return t; }
    return null;
};
const all = (xml, ...names) => names.flatMap(name => elements(xml, name).map(el => textOf(el.inner)).filter(Boolean));

const MONTH = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const ZONES = { gmt: 0, ut: 0, utc: 0, z: 0, est: -300, edt: -240, cst: -360, cdt: -300, mst: -420, mdt: -360, pst: -480, pdt: -420 };

/**
 * A feed's date as an ISO time, or null. RFC 822 as RSS writes it (weekday optional, two- or four-digit year, a
 * numeric offset or a US zone name) and ISO 8601 as Atom and Dublin Core write it (a date alone is its midnight UTC; a
 * time without an offset is in `zone`, minutes east of UTC: the feed's own zone, else UTC). No clock is read and no
 * host's lenient `Date.parse` decides.
 */
export function feedDate(text, zone = 0) {
    const s = String(text ?? '').trim();
    let m = /^(?:[A-Za-z]{3,9},?\s*)?(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{2}|\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([+-]\d{2}:?\d{2}|[A-Za-z]{1,5})?$/.exec(s);
    if (m) {
        const month = MONTH[m[2].toLowerCase()];
        if (month === undefined) return null;
        const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
        let offset = zone;
        if (m[7]) {
            const z = m[7];
            if (/^[+-]/.test(z)) { const d = z.replace(':', ''); offset = (d[0] === '-' ? -1 : 1) * (Number(d.slice(1, 3)) * 60 + Number(d.slice(3, 5))); }
            else if (Object.hasOwn(ZONES, z.toLowerCase())) offset = ZONES[z.toLowerCase()];
            else return null;
        }
        const t = Date.UTC(year, month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0)) - offset * 60000;
        return Number.isFinite(t) ? new Date(t).toISOString() : null;
    }
    m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/.exec(s);
    if (m) {
        // A time with no offset is in the feed's zone; a date alone stays its midnight UTC.
        let offset = m[8] || !m[4] ? 0 : zone;
        if (m[8] && m[8] !== 'Z') { const d = m[8].replace(':', ''); offset = (d[0] === '-' ? -1 : 1) * (Number(d.slice(1, 3)) * 60 + Number(d.slice(3, 5))); }
        const ms = m[7] ? Number(`0.${m[7]}`) * 1000 : 0;
        const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0), Math.round(ms)) - offset * 60000;
        return Number.isFinite(t) ? new Date(t).toISOString() : null;
    }
    return null;
}

/**
 * The feed's text. A response with `bytes` (the request asks `as: "bytes"`) is decoded by the XML declaration's
 * encoding (Folha writes ISO-8859-1); a response with only `text` was decoded as UTF-8 by the runtime.
 */
export function feedText(response) {
    if (response?.bytes instanceof Uint8Array) {
        if (response.status != null && (response.status < 200 || response.status > 299)) throw new Error(`source: ${pathOf(response.url)} answered HTTP ${response.status}`);
        const head = new TextDecoder('ascii').decode(response.bytes.subarray(0, 200));
        const declared = /<\?xml[^>]*encoding\s*=\s*["']([A-Za-z0-9._-]+)["']/.exec(head)?.[1] ?? 'utf-8';
        let decoder;
        try { decoder = new TextDecoder(declared); }
        catch { throw new Error(`rss: ${pathOf(response.url)} declares an unknown encoding ${declared}`); }
        return decoder.decode(response.bytes).replace(/^﻿/, '');
    }
    return bodyOf(response);
}

const isUrl = s => typeof s === 'string' && /^https?:\/\//i.test(s);

/**
 * A feed's `zone` param (`+08:00`: NBS writes Beijing time, `+05:30`: the RBI India time, both with no offset) as
 * minutes east of UTC; absent, 0. A fixed offset, not a zone name: neither country keeps summer time.
 */
export function zoneMinutes(zone) {
    if (zone === undefined || zone === null) return 0;
    const m = /^([+-])(\d{2}):(\d{2})$/.exec(String(zone));
    if (!m || Number(m[2]) > 14 || Number(m[3]) > 59) throw new Error(`rss: zone is the feed's offset from UTC (+08:00), not ${JSON.stringify(zone)}`);
    return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

/** One RSS 2.0 / RSS 1.0 item or Atom entry as the article's fields, before the outlet's own. */
function item(xml, atom, zone = 0) {
    if (atom) {
        const links = elements(xml, 'link').map(el => ({ rel: attr(el.attrs, 'rel') ?? 'alternate', href: attr(el.attrs, 'href') }));
        const link = links.find(l => l.rel === 'alternate' && l.href)?.href ?? null;
        const id = first(xml, 'id');
        const publishedText = first(xml, 'published'), updatedText = first(xml, 'updated');
        const published = feedDate(publishedText, zone), updated = feedDate(updatedText, zone);
        const categories = elements(xml, 'category').map(el => attr(el.attrs, 'label') ?? attr(el.attrs, 'term')).filter(Boolean);
        return {
            id: id ?? link,
            url: link ?? (isUrl(id) ? id : null),
            canonicalUrl: isUrl(id) && id !== link ? id : null,
            headline: first(xml, 'title'),
            summary: first(xml, 'summary', 'content'),
            publishedAt: published ?? updated,
            clock: clockOf(published ? publishedText : updatedText),
            updatedAt: published && updated && updated !== published ? updated : null,
            authors: elements(xml, 'author').map(el => first(el.inner ?? '', 'name')).filter(Boolean),
            categories,
        };
    }
    const guidEl = elements(xml, 'guid')[0];
    const guid = guidEl ? textOf(guidEl.inner) : null;
    const permalink = guidEl && attr(guidEl.attrs, 'isPermaLink') !== 'false' && isUrl(guid);
    const link = first(xml, 'link') ?? (/^<item\s[^>]*rdf:about/.test(xml) ? attr(/^<item(\s[^>]*)>/.exec(xml)[1], 'rdf:about') : null);
    const authors = [...all(xml, 'dc:creator'), ...all(xml, 'author').map(a => /\(([^)]+)\)\s*$/.exec(a)?.[1] ?? (/@/.test(a) ? null : a))].filter(Boolean);
    return {
        id: guid ?? link,
        url: link ?? (permalink ? guid : null),
        canonicalUrl: permalink && guid !== link ? guid : null,
        headline: first(xml, 'title', 'dc:title'),
        summary: first(xml, 'description', 'dc:description'),
        // The Council of the EU's feed (.NET's SyndicationFeed) dates an RSS item only by an Atom `updated` (a10:updated).
        publishedAt: feedDate(first(xml, 'pubDate', 'dc:date', 'a10:updated', 'atom:updated'), zone),
        clock: clockOf(first(xml, 'pubDate', 'dc:date', 'a10:updated', 'atom:updated')),
        updatedAt: null,
        authors,
        categories: all(xml, 'category', 'dc:subject'),
    };
}

/** The terms ids of a feed: the outlet's entry in terms/news.js, or `news-unread` (docs/records.md § 5). */
export function rssTerms({ outlet }) {
    return Object.hasOwn(TERMS, `news-${outlet}`) ? [`news-${outlet}`] : ['news-unread'];
}

export default {
    id: 'rss',
    describe: 'An outlet\'s RSS 2.0, Atom or RSS 1.0 (RDF) feed as news articles; the blueprint names the outlet, its country and its language',
    classes: ['news.article'],
    needs: [],
    optional: [],
    minEvery: '5m',
    terms: rssTerms,
    params: { url: 'string', outlet: 'string', outletCountry: 'string', language: 'string', vantage: 'string?', zone: 'string?' },
    requests({ url, outlet, outletCountry, language, zone }) {
        if (!isUrl(url)) throw new Error(`rss: url is an http(s) address, not ${JSON.stringify(url)}`);
        if (!/^[a-z0-9][a-z0-9.-]*$/.test(outlet ?? '')) throw new Error(`rss: outlet is a lower-case id, not ${JSON.stringify(outlet)}`);
        if (!/^[A-Z]{2}$/.test(outletCountry ?? '')) throw new Error(`rss: outletCountry is ISO 3166-1 alpha-2, not ${JSON.stringify(outletCountry)}`);
        if (!canonicalTag(language)) throw new Error(`rss: language is a BCP 47 tag, not ${JSON.stringify(language)}`);
        zoneMinutes(zone);
        return [{ url, as: 'bytes', headers: { accept: 'application/rss+xml, application/atom+xml, application/rdf+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.1' } }];
    },
    parse({ outlet, outletCountry, language, vantage, zone }, responses) {
        const minutes = zoneMinutes(zone);
        const records = [];
        for (const response of responses) {
            const xml = feedText(response);
            const head = xml.slice(0, 4000);
            const atom = /<feed[\s>]/.test(head) && !/<rss[\s>]/.test(head);
            if (!atom && !/<rss[\s>]/.test(head) && !/<rdf:RDF[\s>]/.test(head)) throw new Error(`rss: ${pathOf(response.url)} is not an RSS, Atom or RDF feed`);
            const items = [...xml.matchAll(atom ? /<entry(?:\s[^>]*)?>[\s\S]*?<\/entry>/g : /<item(?:\s[^>]*)?>[\s\S]*?<\/item>/g)].map(m => m[0]);
            let undated = 0;
            for (const block of items) {
                const a = item(block, atom, minutes);
                if (!a.headline || !a.id || !a.url) continue;
                if (!a.publishedAt) { undated++; continue; }
                const id = a.id.length > 900 ? `${a.id.slice(0, 880)}#${fnv32(a.id)}` : a.id;
                const [section = null, ...rest] = [...new Set(a.categories)];
                records.push({
                    key: `${outlet}${vantage ? `@${vantage}` : ''}:${id}`,
                    class: 'news.article',
                    at: a.publishedAt,
                    title: clip(`${outlet}: ${a.headline}`, 300),
                    about: `outlet:${outlet}`,
                    data: {
                        url: a.url,
                        canonicalUrl: a.canonicalUrl,
                        outlet,
                        outletCountry,
                        language: canonicalTag(language),
                        headline: a.headline,
                        summary: clip(a.summary),
                        publishedAt: a.publishedAt,
                        updatedAt: a.updatedAt,
                        seenAt: null,
                        authors: a.authors.length ? [...new Set(a.authors)] : null,
                        section,
                        entities: rest.length ? rest : null,
                    },
                    // How finely the feed wrote the time: to the second is ±500 ms, a day alone ±12 h.
                    quality: { clock: a.clock },
                });
            }
            // A feed with items and no date on any of them cannot say when anything happened: a failed read, not zero records.
            if (items.length && undated === items.length) throw new Error(`rss: ${pathOf(response.url)} gives no item a date`);
        }
        return records;
    },
};
