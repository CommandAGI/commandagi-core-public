import { clocked, json } from './text.js';

const BASE = 'https://unitedstates.github.io/congress-legislators';
/** A chair's title as the files write it: Chair or Chairman (not Vice Chair, not Ranking Member). */
const CHAIR = /^chair(man|woman)?$/i;

/**
 * The @unitedstates congress-legislators files (docs/sources.md § congress-legislators), keyless: who chairs each named
 * committee (`committees`, THOMAS ids such as SSBK), as `office.holds-office` records, with the chair's ids from the
 * legislators file (bioguide, Wikidata, FEC). Three files a read: the current committee membership, the current
 * legislators and the current committees. The files say who holds a seat now, not since when: `from` and `to` are
 * null, `at` is the membership file's Last-Modified, and a new chair is a new key.
 */
export default {
    id: 'congress-legislators',
    describe: 'unitedstates/congress-legislators: the chair of each named committee of Congress, with the member\'s bioguide, Wikidata and FEC ids; keyless',
    classes: ['office.holds-office'],
    terms: 'congress-legislators',
    needs: [],
    optional: [],
    minEvery: '1d',
    params: { committees: 'string[]' },
    requests({ committees }) {
        for (const c of committees) if (!/^[HSJ][A-Z]{3}$/.test(c)) throw new Error(`congress-legislators: a committee is its THOMAS id (SSBK), not ${JSON.stringify(c)}`);
        const headers = { accept: 'application/json' };
        return ['committee-membership-current.json', 'legislators-current.json', 'committees-current.json'].map(f => ({ url: `${BASE}/${f}`, headers }));
    },
    parse({ committees }, responses) {
        const bodies = responses.map(json);
        if (bodies.length !== 3) throw new Error(`congress-legislators: three files, not ${bodies.length}`);
        const [membership, legislators, names] = bodies;
        const membershipResponse = responses[0];
        if (!Array.isArray(legislators) || !Array.isArray(names) || typeof membership !== 'object') throw new Error('congress-legislators: not the files it reads');
        const modified = Object.entries(membershipResponse.headers ?? {}).find(([name]) => name.toLowerCase() === 'last-modified')?.[1];
        const at = Number.isFinite(Date.parse(modified)) ? new Date(Date.parse(modified)).toISOString() : null;
        if (!at) throw new Error('congress-legislators: the membership file has no Last-Modified');
        const byBioguide = new Map(legislators.map(l => [l.id?.bioguide, l]));
        const committeeName = new Map(names.map(c => [c.thomas_id, c.name]));
        const records = [];
        for (const committee of committees) {
            for (const seat of membership[committee] ?? []) {
                if (!CHAIR.test(seat.title ?? '') || !seat.bioguide) continue;
                const l = byBioguide.get(seat.bioguide);
                const name = l?.name?.official_full ?? seat.name;
                const office = `committee:${committee}:chair`;
                const officeName = `Chair, ${committeeName.get(committee) ?? committee}`;
                records.push({
                    key: `${office}:${seat.bioguide}`,
                    class: 'office.holds-office',
                    at,
                    title: `${name}: ${officeName} (${seat.title})`,
                    about: office,
                    data: {
                        person: name,
                        personIds: [`bioguide:${seat.bioguide}`, ...(l?.id?.wikidata ? [`wikidata:${l.id.wikidata}`] : []), ...(l?.id?.fec ?? []).map(f => `fec:${f}`)],
                        office, officeName, title: seat.title, from: null, to: null,
                        source: `${BASE}/committee-membership-current.json`,
                        country: 'USA', previous: null,
                    },
                });
            }
        }
        return clocked(records);
    },
};
