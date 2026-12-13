import { bodyOf, clip, clocked, csvRows, fnv32 } from './text.js';

const CSV = 'https://data.trade.gov/downloadable_consolidated_screening_list/v1/consolidated.csv';
/** The lists the file holds, by the abbreviation it prints in parentheses after each list's name. */
export const CSL_LISTS = Object.freeze({
    EL: 'Entity List (BIS)', DPL: 'Denied Persons List (BIS)', UVL: 'Unverified List (BIS)', MEU: 'Military End User List (BIS)',
    DTC: 'ITAR Debarred (State)', ACN: 'Nonproliferation Sanctions (State)', SDN: 'Specially Designated Nationals (OFAC)',
    SSI: 'Sectoral Sanctions Identifications (OFAC)', CMIC: 'Non-SDN Chinese Military-Industrial Complex Companies (OFAC)',
    'NS-MBS': 'Non-SDN Menu-Based Sanctions (OFAC)', PLC: 'Palestinian Legislative Council (OFAC)', CAP: 'CAPTA List (OFAC)',
});

/** The list's abbreviation in a `source` cell: "Entity List (EL) - Bureau …" → EL; "(NS-MBS List)" → NS-MBS. */
export const listOf = source => /\(([A-Z][A-Z-]*)(?: List)?\)/.exec(String(source ?? ''))?.[1] ?? null;
const split = (text, max) => String(text ?? '').split(';').map(s => s.trim()).filter(Boolean).slice(0, max);

/** The answer's Last-Modified as an ISO time: when ITA published this state of the file. */
function publishedAt(response) {
    const header = Object.entries(response.headers ?? {}).find(([name]) => name.toLowerCase() === 'last-modified')?.[1];
    const t = header ? Date.parse(header) : NaN;
    if (!Number.isFinite(t)) throw new Error('trade-csl: the answer has no Last-Modified date');
    return new Date(t).toISOString();
}

/**
 * The Consolidated Screening List (keyless; docs/sources.md § trade-csl): the International Trade Administration's one
 * file of the export screening lists of Commerce (BIS: the Entity List, Denied Persons, Unverified, Military End
 * User), State (ITAR debarred, nonproliferation sanctions) and the Treasury (OFAC's SDN and non-SDN lists). The
 * search API needs a subscription key; the file does not (16.8 MB, about 26 000 entries, 2026-10-13).
 *
 * `lists` keeps the named lists (EL, DPL, UVL, MEU, DTC, ACN, SDN, SSI, CMIC, NS-MBS, PLC, CAP). Every entry of them
 * each read. Key `<list>:<_id>:<FNV-1a of the row>`: a new entry and a changed one (an address, a Federal Register
 * citation added) are new keys, and the runtime's dedup of keys does the diff, as `ofac-sdn` does. One entry may be
 * on two lists (an OFAC entry on SSI and NS-MBS): the list keeps them apart. `at` is the file's Last-Modified. A
 * removal is not seen: the file has no delta.
 */
export default {
    id: 'trade-csl',
    describe: 'Consolidated Screening List file (trade.gov): the BIS Entity List and the other export screening lists, each new or changed entry; keyless',
    classes: ['csl.*'],
    terms: 'trade-csl',
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { lists: 'string[]' },
    requests({ lists }) {
        for (const l of lists ?? []) if (!Object.hasOwn(CSL_LISTS, l)) throw new Error(`trade-csl: a list is one of ${Object.keys(CSL_LISTS).join(', ')}`);
        return [{ url: CSV, headers: { accept: 'text/csv' } }];
    },
    parse({ lists }, responses) {
        const wanted = new Set(lists);
        const records = [];
        for (const response of responses) {
            const text = bodyOf(response);
            const at = publishedAt(response);
            const rows = csvRows(text);
            const header = rows.shift() ?? [];
            const col = Object.fromEntries(header.map((name, i) => [name.trim(), i]));
            for (const name of ['_id', 'source', 'name']) if (col[name] === undefined) throw new Error(`trade-csl: the file has no ${name} column`);
            for (const row of rows) {
                const f = name => (col[name] === undefined ? '' : (row[col[name]] ?? '').trim());
                const list = listOf(f('source'));
                if (!list || !wanted.has(list) || !f('_id')) continue;
                const addresses = split(f('addresses'), 10);
                const countries = [...new Set(addresses.map(a => /,\s*([A-Z]{2})$/.exec(a)?.[1]).filter(Boolean))];
                records.push({
                    key: `${list}:${f('_id')}:${fnv32(row.join('\u001f'))}`,
                    class: `csl.${list.toLowerCase()}`,
                    at,
                    title: clip(`${list}: ${f('name')}${countries.length ? ` (${countries.join(', ')})` : ''}${f('start_date') ? `, listed ${f('start_date')}` : ''}`, 300),
                    about: `csl:${list.toLowerCase()}:${f('_id')}`,
                    data: {
                        list,
                        source: f('source'),
                        id: f('_id'),
                        entityNumber: f('entity_number') || null,
                        type: f('type') || null,
                        programs: split(f('programs'), 20),
                        name: f('name'),
                        altNames: split(f('alt_names'), 20),
                        addresses,
                        countries,
                        federalRegister: clip(f('federal_register_notice'), 500),
                        start: /^\d{4}-\d{2}-\d{2}$/.test(f('start_date')) ? f('start_date') : null,
                        end: /^\d{4}-\d{2}-\d{2}$/.test(f('end_date')) ? f('end_date') : null,
                        licenseRequirement: clip(f('license_requirement'), 500),
                        licensePolicy: clip(f('license_policy'), 300),
                        remarks: clip(f('remarks'), 1000),
                        listUrl: f('source_list_url') || null,
                        published: at,
                    },
                });
            }
        }
        return clocked(records);
    },
};
