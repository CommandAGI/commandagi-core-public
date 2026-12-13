import { clocked, json } from './text.js';

/** The day of a version link (`…/specifications/webgpu/versions/20260915` → 2026-09-15). */
const dayOf = href => {
    const m = /\/versions\/(\d{4})(\d{2})(\d{2})$/.exec(String(href ?? ''));
    return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};

/**
 * The W3C API (docs/sources.md § w3c), keyless: one group's specifications with each one's newest publication on
 * w3.org/TR (`/groups/{type}/{shortname}/specifications?embed=1`), one request a read. A publication is a record (key:
 * the shortname and its day), so the log keeps every publication read after the first.
 */
export default {
    id: 'w3c',
    describe: "W3C API: the newest publication of each specification of one W3C group (Working Draft, Candidate Recommendation, Recommendation …); keyless",
    classes: ['w3c.publication'],
    terms: 'w3c',
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { group: 'string' },
    requests({ group }) {
        if (!/^(wg|ig|cg|bg|tf|other)\/[a-z0-9-]+$/.test(group)) throw new Error(`w3c: a group is <type>/<shortname> (wg/gpu), not ${JSON.stringify(group)}`);
        return [{ url: `https://api.w3.org/groups/${group}/specifications?embed=1&items=100`, headers: { accept: 'application/json' } }];
    },
    parse({ group }, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (body.error || body.message) throw new Error(`w3c: ${body.error ?? body.message}`);
            const specs = body._embedded?.specifications;
            if (!Array.isArray(specs)) throw new Error('w3c: no specifications in the answer');
            for (const s of specs) {
                const latest = s._links?.['latest-version'];
                const published = dayOf(latest?.href);
                if (!s.shortname || !published) continue;
                const status = latest.title ?? 'unknown';
                records.push({
                    key: `${s.shortname}:${published}`,
                    class: 'w3c.publication',
                    at: published,
                    title: `${s.title} (${s.shortname}): ${status}, ${published}`,
                    about: `w3c:${group}`,
                    data: { spec: s.shortname, title: s.title ?? s.shortname, status, published, group, url: s.shortlink ?? `https://www.w3.org/TR/${s.shortname}/`, editorsDraft: s['editor-draft'] ?? null },
                });
            }
        }
        return clocked(records);
    },
};
