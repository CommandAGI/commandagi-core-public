import { blocks, bodyOf, clip, clocked, tagText } from './text.js';
import { feedDate } from './rss.js';

const FEED = 'https://press.un.org/en/rss.xml';
/** A press release's address: `/en/<year>/<document>.doc.htm`, the document a prefix of letters and a number. */
const DOCUMENT = /\/en\/\d{4}\/([a-z]+)(\d+)\.doc\.htm/;
/** The body each document prefix speaks for (the UN's own symbols: SC/…, GA/…, SG/SM/…, ECOSOC/…). */
const BODIES = [
    [/^sc$/, 'security-council'],
    [/^ga/, 'general-assembly'],
    [/^sg/, 'secretary-general'],
    [/^ecosoc/, 'ecosoc'],
    [/^db$/, 'noon-briefing'],
    [/^(hr|ohchr)/, 'human-rights'],
];
const bodyOfPrefix = prefix => BODIES.find(([re]) => re.test(prefix))?.[1] ?? 'other';
const COUNT = { none: 0, no: 0, one: 1, two: 2, three: 3, four: 4, five: 5 };
const countOf = word => (/^\d+$/.test(word) ? Number(word) : COUNT[String(word).toLowerCase()] ?? null);

/**
 * A vote the lead paragraph states: "by a recorded vote of 13 in favour to none against, with 2 abstentions", or
 * "unanimously". Null when the words say no vote.
 */
export function voteOf(text) {
    const t = String(text ?? '');
    const m = /vote of (\d+) in favou?r to (\w+) against(?:[^,.;]*?)?,? with (\w+) abstentions?/i.exec(t);
    if (m) return { for: Number(m[1]), against: countOf(m[2]), abstentions: countOf(m[3]), unanimous: false };
    if (/\bunanimously\b/i.test(t) && /\badopt/i.test(t)) return { for: null, against: 0, abstentions: 0, unanimous: true };
    return null;
}

/**
 * UN Meetings Coverage and Press Releases (keyless; docs/sources.md § un-press): the press.un.org feed, the newest ten
 * releases of every body. Each item is a `un.press.<body>` record, the body from the document's symbol in its address
 * (`sc16473` → the Security Council). `bodies` keeps those bodies. A Security Council release names the resolutions
 * it reports (`resolution 2800 (2026)`) and, when its lead says so, the vote. The vote is what the release's lead
 * paragraph states, not the official voting record: the UN Digital Library's voting data refuse automated readers
 * (robots.txt disallows /search and /rss, and its search answered a challenge on 2026-10-13).
 */
export default {
    id: 'un-press',
    describe: 'UN Meetings Coverage and Press Releases RSS: each release by body (Security Council, General Assembly, Secretary-General …), with the resolutions and the vote its lead states; keyless',
    classes: ['un.press.*'],
    terms: 'un-press',
    needs: [],
    optional: [],
    minEvery: '15m',
    params: { bodies: 'string[]?' },
    requests() {
        return [{ url: FEED, headers: { accept: 'application/rss+xml, text/xml' } }];
    },
    parse({ bodies }, responses) {
        const wanted = bodies?.length ? new Set(bodies) : null;
        const records = [];
        for (const response of responses) {
            const xml = bodyOf(response);
            if (!/<rss\b/.test(xml)) throw new Error('un-press: the answer is not the press feed');
            for (const item of blocks(xml, 'item')) {
                const url = tagText(item, 'link');
                const m = DOCUMENT.exec(url ?? '');
                const at = feedDate(tagText(item, 'pubDate'));
                if (!m || !at) continue;
                const body = bodyOfPrefix(m[1]);
                if (wanted && !wanted.has(body)) continue;
                const headline = tagText(item, 'title');
                const lead = clip(tagText(item, 'description'), 1000);
                const resolutions = [...new Set([...`${headline} ${lead ?? ''}`.matchAll(/resolutions? (\d{3,4}) \((\d{4})\)/gi)].map(r => `${r[1]} (${r[2]})`))];
                records.push({
                    key: `un-press:${m[1]}${m[2]}`,
                    class: `un.press.${body}`,
                    at,
                    title: clip(`${m[1].toUpperCase()}/${m[2]}: ${headline}`, 300),
                    about: `un:${body}`,
                    data: {
                        document: `${m[1]}${m[2]}`,
                        body,
                        headline,
                        lead,
                        url,
                        resolutions,
                        vote: body === 'security-council' ? voteOf(lead) : null,
                    },
                });
            }
        }
        return clocked(records);
    },
};
