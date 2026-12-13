import { clip, clocked, daysBefore, json } from './text.js';

/** The last word of a Datatracker resource URI (`/api/v1/name/doctypename/draft/` → `draft`). */
const slugOf = uri => (uri ? String(uri).split('/').filter(Boolean).at(-1) : null);
const time = t => (Number.isFinite(Date.parse(t)) ? new Date(Date.parse(t)).toISOString().replace('.000Z', 'Z') : null);

/**
 * The IETF Datatracker's API (docs/sources.md § ietf-datatracker), keyless: the Internet-Drafts and RFCs of one working
 * group (`group`, its acronym) changed from seven days before `since`, at most 200 a read. The API orders by no time,
 * so every read names a window: a first read starts 30 days back (`start`). A draft's revision is a record (key: name
 * and revision); an RFC is one record.
 */
export default {
    id: 'ietf-datatracker',
    describe: 'IETF Datatracker: Internet-Draft revisions and RFCs of one working group; keyless',
    classes: ['ietf.draft', 'ietf.rfc'],
    terms: 'ietf',
    needs: [],
    optional: [],
    minEvery: '1h',
    start: '30d',
    params: { group: 'string' },
    requests({ group }, { since } = {}) {
        if (!/^[a-z0-9-]+$/.test(group)) throw new Error(`ietf-datatracker: a group is its acronym (httpbis), not ${JSON.stringify(group)}`);
        const q = new URLSearchParams({ group__acronym: group, type__slug__in: 'draft,rfc' });
        if (since) q.set('time__gte', daysBefore(since, 7));
        q.set('limit', '200');
        q.set('format', 'json');
        return [{ url: `https://datatracker.ietf.org/api/v1/doc/document/?${q}`, headers: { accept: 'application/json' } }];
    },
    parse({ group }, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (body.error) throw new Error(`ietf-datatracker: ${body.error}`);
            if (!Array.isArray(body.objects)) throw new Error('ietf-datatracker: no objects in the answer');
            for (const d of body.objects) {
                const changed = time(d.time);
                const type = slugOf(d.type);
                if (!d.name || !changed) continue;
                const common = { group, title: clip(d.title, 500) ?? d.name, abstract: clip(d.abstract, 1000), pages: Number.isInteger(d.pages) ? d.pages : null, changed };
                if (type === 'rfc' && Number.isInteger(d.rfc_number)) {
                    records.push({
                        key: `rfc${d.rfc_number}`,
                        class: 'ietf.rfc',
                        at: changed,
                        title: clip(`RFC ${d.rfc_number} (${group}, ${slugOf(d.std_level) ?? 'no level'}): ${common.title}`, 300),
                        about: `ietf:${group}`,
                        data: { number: d.rfc_number, ...common, level: slugOf(d.std_level), url: `https://datatracker.ietf.org/doc/rfc${d.rfc_number}/` },
                    });
                }
                else if (type === 'draft' && d.rev) {
                    records.push({
                        key: `${d.name}-${d.rev}`,
                        class: 'ietf.draft',
                        at: changed,
                        title: clip(`${d.name}-${d.rev}: ${common.title}`, 300),
                        about: `ietf:${group}`,
                        data: { name: d.name, rev: d.rev, ...common, intendedLevel: slugOf(d.intended_std_level), expires: time(d.expires), url: `https://datatracker.ietf.org/doc/${d.name}/${d.rev}/` },
                    });
                }
            }
        }
        return clocked(records);
    },
};
