import { clip, clocked, fnv32, json } from './text.js';

const VENUE = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9._-]+){1,5}$/;
const MONTH = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const pad = (n) => String(n).padStart(2, '0');

/** "Dec 06 2026" or a time in ms (OpenReview writes both) as a day; null otherwise. */
function dayOf(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return new Date(v).toISOString().slice(0, 10);
    const m = /^([A-Z][a-z]{2}) (\d{1,2}) (\d{4})$/.exec(String(v ?? '').trim());
    if (m && MONTH[m[1]]) return `${m[3]}-${pad(MONTH[m[1]])}-${pad(m[2])}`;
    if (/^\d{10,13}$/.test(String(v ?? ''))) return dayOf(Number(v));
    return null;
}

/** "Name: May 07 2026 11:59AM UTC-0" (the venue's `date` line, comma-separated) as `{ name, at }`; others dropped. */
function deadlinesOf(text) {
    const out = [];
    for (const part of String(text ?? '').split(',')) {
        const m = /^\s*([^:]+):\s*([A-Z][a-z]{2}) (\d{1,2}) (\d{4}) (\d{1,2}):(\d{2})(AM|PM) UTC([+-]\d{1,2})\s*$/.exec(part);
        if (!m || !MONTH[m[2]]) continue;
        let h = Number(m[5]) % 12;
        if (m[7] === 'PM') h += 12;
        const t = Date.UTC(Number(m[4]), MONTH[m[2]] - 1, Number(m[3]), h, Number(m[6])) - Number(m[8]) * 3600000;
        out.push({ name: m[1].trim(), at: new Date(t).toISOString() });
    }
    return out;
}

/**
 * OpenReview's API (docs/sources.md § openreview), keyless: one venue's group (`venue`, its id:
 * `NeurIPS.cc/2026/Conference`), which says the edition's name, site, place, first day and its submission dates. One
 * `venue.edition` per state of those facts (key: an FNV-1a hash of them), `at` the group's last change. The papers
 * themselves (the notes) answer anonymous automated reads with a challenge page: they are not read (§ sources looked
 * at and not built). The metadata is CC0 (OpenReview's terms, "Metadata Dedication").
 */
export default {
    id: 'openreview',
    describe: "OpenReview: a conference edition's name, site, place, first day and submission deadlines, from its venue group; keyless",
    classes: ['venue.edition'],
    terms: 'openreview',
    needs: [],
    optional: [],
    minEvery: '6h',
    // Its `ratelimit-policy` header says 180 a minute per address (docs/sources.md § openreview).
    rate: { by: 'openreview', limits: [{ per: '1m', max: 180 }] },
    params: { venue: 'string' },
    requests({ venue }) {
        if (!VENUE.test(venue)) throw new Error(`openreview: venue is a group id (NeurIPS.cc/2026/Conference), not ${JSON.stringify(venue)}`);
        return [{ url: `https://api2.openreview.net/groups?${new URLSearchParams({ id: venue })}`, headers: { accept: 'application/json' } }];
    },
    parse({ venue }, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.groups)) throw new Error(`openreview: ${body.message ?? body.name ?? 'not a group answer'}`);
            for (const g of body.groups) {
                if (g.id !== venue) continue;
                const c = g.content ?? {};
                const v = (k) => c[k]?.value ?? null;
                const said = {
                    name: clip(v('subtitle'), 200), title: clip(v('title'), 300), website: clip(v('website'), 300), location: clip(v('location'), 200),
                    starts: dayOf(v('start_date')), deadlines: deadlinesOf(v('date')),
                };
                const changed = Number.isFinite(g.mdate) ? g.mdate : g.cdate;
                if (!Number.isFinite(changed)) continue;
                const when = [said.starts && `starts ${said.starts}`, said.location && `in ${said.location}`].filter(Boolean).join(' ');
                const last = said.deadlines.at(-1);
                records.push({
                    key: `openreview:${venue}:${fnv32(JSON.stringify(said))}`,
                    class: 'venue.edition',
                    at: new Date(changed).toISOString(),
                    title: clip(`${said.name ?? venue}${when ? `: ${when}` : ''}${last ? `; ${last.name} ${last.at.slice(0, 10)}` : ''}`, 300),
                    about: `openreview:${venue}`,
                    data: { venue, ...said, url: `https://openreview.net/group?id=${venue}` },
                });
            }
        }
        return clocked(records);
    },
};
