import { blocks, bodyOf, clip, clocked, decodeEntities, tagText } from './text.js';

const SITE = 'https://caselaw.nationalarchives.gov.uk';
/** A court code of Find Case Law's URLs (`uksc`, `ewca/civ`, `ewhc/admin`): letters, then a slash and letters. */
const COURT = /^[a-z]+(\/[a-z]+)?$/;

/** An attribute of the first `<tag …>` in `xml` whose attributes include `where` (or of the first such tag), or null. */
function attr(xml, tag, name, where = null) {
    for (const m of xml.matchAll(new RegExp(`<${tag}\\s([^>]*?)/?>`, 'g'))) {
        if (where && !m[1].includes(where)) continue;
        const a = new RegExp(`\\b${name}="([^"]*)"`).exec(m[1]);
        if (a) return decodeEntities(a[1]);
    }
    return null;
}

/** The text of `<tna:identifier type="…">` of one type, or null. */
function identifier(entry, type) {
    const m = new RegExp(`<tna:identifier\\s[^>]*type="${type}"[^>]*>([^<]*)</tna:identifier>`).exec(entry);
    return m ? decodeEntities(m[1]).trim() : null;
}

/**
 * The National Archives' Find Case Law (docs/sources.md § find-case-law): the newest judgments of one court of England
 * and Wales or the United Kingdom, from its Atom feed (`/atom.xml?court=<code>`, newest handed down first, 50 a read),
 * keyless, under the Open Justice Licence. One `court.judgment` record per document, keyed by its document URI, so a
 * later revision of the same judgment is not a second record. The court code is the feed's (`uksc`, `ukpc`,
 * `ewca/civ`, `ewca/crim`); the record's court id writes its slash as a dash (`ewca-civ`).
 *
 * The licence does not cover computational analysis of the judgments' text: the adapter reads the feed's metadata only
 * (the court, the day, the neutral citation, the links), never a judgment's text.
 */
export default {
    id: 'find-case-law',
    describe: "The National Archives' Find Case Law: a UK court's newest judgments (Atom feed), keyless, Open Justice Licence",
    classes: ['court.judgment'],
    terms: 'find-case-law',
    needs: [],
    optional: [],
    minEvery: '1h',
    // 1 000 requests in any five minutes per address (the API's documentation, read 2026-11-21).
    rate: { by: 'find-case-law', limits: [{ per: '1m', max: 200 }] },
    params: { court: 'string' },
    requests({ court }) {
        if (!COURT.test(court ?? '')) throw new Error(`find-case-law: court is a Find Case Law court code (uksc, ewca/civ), not ${JSON.stringify(court)}`);
        const q = new URLSearchParams({ court, order: '-date', per_page: '50' });
        return [{ url: `${SITE}/atom.xml?${q}`, headers: { accept: 'application/atom+xml, application/xml' } }];
    },
    parse({ court }, responses) {
        const records = [];
        const id = court.replace('/', '-');
        for (const response of responses) {
            const xml = bodyOf(response);
            if (!/<feed[\s>]/.test(xml)) throw new Error('find-case-law: the answer is not an Atom feed');
            for (const entry of blocks(xml, 'entry')) {
                const uri = tagText(entry, 'tna:uri');
                const published = tagText(entry, 'published')?.slice(0, 10) ?? null;
                if (!uri || !/^\d{4}-\d{2}-\d{2}$/.test(published ?? '')) continue;
                const courtName = tagText(entry, 'name');
                const caseName = tagText(entry, 'title') ?? '';
                const citation = identifier(entry, 'ukncn');
                const page = [...entry.matchAll(/<link\s([^>]*?)\/?>/g)].map(m => m[1]).find(a => /rel="alternate"/.test(a) && !/\btype=/.test(a));
                const url = page ? decodeEntities(/href="([^"]*)"/.exec(page)?.[1] ?? '') : `${SITE}/${uri}`;
                records.push({
                    key: `${id}:${uri}`,
                    class: 'court.judgment',
                    at: published,
                    title: clip(`${citation ?? courtName ?? id}: ${caseName}, handed down ${published}`, 300),
                    about: `court:${id}`,
                    data: {
                        court: id, courtName: courtName ?? null, citation, ecli: null, caseName: clip(caseName, 500), delivered: published,
                        formation: null, importance: null, countries: ['GBR'], applications: [], conclusion: null,
                        url, document: attr(entry, 'link', 'href', 'type="application/pdf"'),
                    },
                });
            }
        }
        return clocked(records);
    },
};
