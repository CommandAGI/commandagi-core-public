import { blocks, bodyOf, clip, clocked, csvRows, DAY_CLOCK, fnv32, tagText } from './text.js';

const SLS = 'https://sanctionslistservice.ofac.treas.gov/api';
const SDN_CSV = `${SLS}/PublicationPreview/exports/SDN.CSV`;
/** The delta files of a year, newest first (a POST with an empty body; GET answers 405). */
const deltaArchive = year => `${SLS}/PublicationPreview/GetDeltaFileArchive?year=${year}`;
/** One delta file (it redirects to the file's S3 copy). */
const deltaFile = name => `${SLS}/download/delta?filename=DeltaArchive/${name}`;
/*
 * Every request says `socket`: the Worker's fetch() never completes a TLS handshake with the Sanctions List Service
 * (HTTP 525 after 30 s, or the read's timeout, from 2026-11-20); a TLS socket of the Worker reads it, and follows its
 * redirect to the file's S3 copy (5.8 MB on 2026-11-21) in about a second (docs/sources.md § the socket path).
 */
/** A read takes at most this many delta files: the ones after `since`, oldest first. */
const DELTAS_A_READ = 5;
const COLUMNS = ['entry', 'name', 'type', 'programs', 'title', 'callSign', 'vesselType', 'tonnage', 'grossTonnage', 'vesselFlag', 'vesselOwner', 'remarks'];
/** OFAC writes an empty field as `-0-` (with a trailing space outside the quotes). */
const value = text => { const t = String(text ?? '').trim(); return t === '' || t === '-0-' ? null : t; };

/** The answer's Last-Modified as an ISO time: when OFAC published this state of the list. */
function publishedAt(response) {
    const header = Object.entries(response.headers ?? {}).find(([name]) => name.toLowerCase() === 'last-modified')?.[1];
    const t = header ? Date.parse(header) : NaN;
    if (!Number.isFinite(t)) throw new Error('ofac-sdn: the answer has no Last-Modified date');
    return new Date(t).toISOString();
}

/** Which of the three answers a response is: the archive list (JSON), a delta file (XML) or the list (CSV). */
function kindOf(text) {
    if (/^\s*\[/.test(text)) return 'archive';
    if (/^\s*(<\?xml[^>]*>\s*)?<sanctionsData\b/.test(text)) return 'delta';
    return 'csv';
}

/** The entries one delta file removes from the SDN list. */
function removals(xml) {
    const published = tagText(xml, 'datePublished');
    const at = published && Number.isFinite(Date.parse(published)) ? new Date(Date.parse(published)).toISOString() : null;
    if (!at) throw new Error('ofac-sdn: a delta file without its datePublished');
    const out = [];
    for (const entity of blocks(xml, 'entity')) {
        const open = /^<entity\s[^>]*>/.exec(entity)[0];
        if (!/\baction="remove"/.test(open)) continue;
        const lists = blocks(entity, 'sanctionsList').map(b => tagText(b, 'sanctionsList'));
        if (!lists.includes('SDN List')) continue;
        const entry = Number(/\bid="(\d+)"/.exec(open)?.[1]);
        if (!Number.isSafeInteger(entry)) continue;
        const primary = blocks(entity, 'name').find(n => tagText(n, 'isPrimary') === 'true') ?? blocks(entity, 'name')[0] ?? '';
        const name = tagText(primary, 'formattedFullName');
        const type = (tagText(entity, 'entityType') ?? 'entity').toLowerCase();
        const programs = blocks(entity, 'sanctionsProgram').map(b => tagText(b, 'sanctionsProgram')).filter(Boolean);
        out.push({
            key: `${entry}:removed:${at.slice(0, 10)}`,
            class: 'sanctions.ofac.sdn.removed',
            at,
            title: clip(`OFAC SDN ${entry} removed: ${name ?? '(no name)'} (${type}; ${programs.join(', ')})`, 300),
            about: `ofac:${entry}`,
            data: { entry, name, type, programs, published: at },
            // datePublished is a day written as midnight New York time.
            quality: { clock: DAY_CLOCK },
        });
    }
    return out;
}

/**
 * OFAC's Specially Designated Nationals list, `SDN.CSV` from the Sanctions List Service (docs/sources.md § ofac-sdn):
 * every current entry, each read. Key `<entry number>:<FNV-1a of the entry's fields>`: a new entry and a changed entry
 * (a program added, a name or remark corrected) are new keys, and the dedup of keys does the diff. `at` is the file's
 * Last-Modified time, when OFAC published this state of the list. Programs are the CSV's `] [`-separated list.
 *
 * A removal comes from OFAC's delta files: with `since`, a read also lists the year's delta files (a POST), `more`
 * names those published after `since`, and each SDN entry a file removes is a `sanctions.ofac.sdn.removed` record
 * (key `<entry>:removed:<date>`). A first read (no `since`) reads no delta: there is nothing before it to remove.
 */
export default {
    id: 'ofac-sdn',
    describe: 'OFAC SDN list (Sanctions List Service SDN.CSV): each new or changed entry, and each removal (delta files); keyless',
    classes: ['sanctions.ofac.sdn', 'sanctions.ofac.sdn.removed'],
    terms: 'ofac',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: {},
    requests(params, { since } = {}) {
        const out = [{ url: SDN_CSV, headers: { accept: 'text/csv' }, socket: true }];
        if (since) {
            const year = Number(since.slice(0, 4));
            // A since in late December: the next year's first files are in the next year's list.
            for (const y of since.slice(5, 7) === '12' ? [year, year + 1] : [year])
                out.push({ url: deltaArchive(y), method: 'POST', body: '', headers: { accept: 'application/json' }, socket: true });
        }
        return out;
    },
    more(params, responses, { since } = {}) {
        if (!since) return [];
        const day = since.slice(0, 10);
        const files = responses.filter(r => r.status >= 200 && r.status < 300 && kindOf(r.text) === 'archive')
            .flatMap(r => JSON.parse(r.text))
            .filter(f => typeof f?.fileName === 'string' && /^\d{4}-\d{2}-\d{2}_delta\.xml$/.test(f.fileName) && f.fileName.slice(0, 10) > day)
            .map(f => f.fileName)
            .sort()
            .slice(0, DELTAS_A_READ);
        return files.map(name => ({ url: deltaFile(name), headers: { accept: 'text/xml' }, socket: true }));
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            // The file ends with a DOS end-of-file character (0x1A).
            const text = bodyOf(response).replace(/\x1a\s*$/, '');
            const kind = kindOf(text);
            if (kind === 'archive') continue;
            if (kind === 'delta') {
                records.push(...removals(text));
                continue;
            }
            const at = publishedAt(response);
            for (const row of csvRows(text)) {
                if (row.length < COLUMNS.length || !/^\d+$/.test(row[0].trim())) continue;
                const e = Object.fromEntries(COLUMNS.map((name, i) => [name, value(row[i])]));
                const programs = e.programs ? e.programs.split('] [').map(p => p.trim()).filter(Boolean) : [];
                const type = e.type ?? 'entity';
                records.push({
                    key: `${e.entry}:${fnv32(row.map(value).join('\u001f'))}`,
                    class: 'sanctions.ofac.sdn',
                    at,
                    title: clip(`OFAC SDN ${e.entry}: ${e.name} (${type}; ${programs.join(', ')})`, 300),
                    about: `ofac:${e.entry}`,
                    data: {
                        entry: Number(e.entry), name: e.name, type, programs, title: e.title,
                        vessel: type === 'vessel' ? { callSign: e.callSign, type: e.vesselType, tonnage: e.tonnage, grossTonnage: e.grossTonnage, flag: e.vesselFlag, owner: e.vesselOwner } : null,
                        remarks: clip(e.remarks, 2000), published: at,
                    },
                });
            }
        }
        return clocked(records);
    },
};
