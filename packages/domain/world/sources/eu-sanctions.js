import { bodyOf, clip, clocked, fnv32 } from './text.js';

/** The file's public token is printed on the Commission's page for every reader: it is not a secret. */
const LIST = 'https://webgate.ec.europa.eu/fsd/fsf/public/files/csvFullSanctionsList_1_1/content?token=dG9rZW4tMjAxNw';

/**
 * The rows of a `;`-separated file with `"` quoting, one at a time: the file is about 25 MB, and a list of all its rows
 * would hold every field at once.
 */
function* rows(text) {
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
            else if (c === '"') quoted = false;
            else field += c;
        }
        else if (c === '"') quoted = true;
        else if (c === ';') { row.push(field); field = ''; }
        else if (c === '\n' || c === '\r') {
            if (c === '\r' && text[i + 1] === '\n') i++;
            row.push(field);
            if (row.length > 1 || row[0] !== '') yield row;
            row = []; field = '';
        }
        else field += c;
    }
    if (field !== '' || row.length) { row.push(field); yield row; }
}

const KINDS = { P: 'person', E: 'entity' };
const dmy = text => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text ?? ''); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };

function record(rowsOf, col) {
    const first = rowsOf[0];
    const get = (row, name) => row[col[name]] || null;
    const all = name => [...new Set(rowsOf.map(r => get(r, name)).filter(Boolean))];
    const id = get(first, 'Entity_LogicalId');
    const acts = rowsOf.flatMap(r => Object.keys(col).filter(n => n.endsWith('_Regulation_PublicationDate')).map(n => get(r, n))).filter(Boolean).sort();
    const kind = KINDS[get(first, 'Entity_SubjectType')] ?? 'entity';
    const names = all('NameAlias_WholeName');
    const programmes = all('Entity_Regulation_Programme');
    const reference = get(first, 'Entity_EU_ReferenceNumber');
    // An identification row is one document or registry number; a row with no number is another kind of row. The file
    // writes the cell as `<number> (<type code>-<type name>) <remark>`: the number is what stands before that group.
    const flag = (r, n) => get(r, n) === 'YES';
    const identifications = rowsOf.filter(r => get(r, 'Identification_Number')).map(r => {
        const type = (get(r, 'Identification_TypeCode') ?? '').toLowerCase(), cell = get(r, 'Identification_Number');
        const at = cell.indexOf(` (${type}-`);
        return {
            type, number: (at > 0 ? cell.slice(0, at) : cell).trim(), country: get(r, 'Identification_CountryIso2Code'),
            knownFalse: flag(r, 'Identification_KnownFalse'), knownExpired: flag(r, 'Identification_KnownExpired'),
            revoked: flag(r, 'Identification_RevokedByIssuer'), lost: flag(r, 'Identification_ReportedLost'),
        };
    });
    const at = acts.at(-1) ?? get(first, 'Entity_DesignationDate');
    if (!id || !at) return null;
    // The generation date changes every day; the rest of the rows is the entry.
    const content = rowsOf.map(r => r.filter((_, i) => i !== col.fileGenerationDate).join('\u001f')).join('\u001e');
    return {
        key: `${id}:${fnv32(content)}`,
        class: `sanctions.eu.${kind}`,
        at,
        title: clip(`EU ${programmes.join(', ')} ${reference ?? id}: ${names[0] ?? 'unnamed'} (${kind}${at ? `, newest act ${at}` : ''})`, 300),
        about: `eu-sanctions:${reference ?? id}`,
        data: {
            id: Number(id), reference, un: get(first, 'Entity_UnitedNationId'), kind: get(first, 'Entity_SubjectType_ClassificationCode'), programmes, names: names.slice(0, 20),
            designated: get(first, 'Entity_DesignationDate'), newestAct: acts.at(-1) ?? null, regulations: all('Entity_Regulation_NumberTitle').slice(0, 10),
            citizenship: all('Citizenship_CountryIso2Code'), identifications: identifications.slice(0, 20), remark: clip(get(first, 'Entity_Remark'), 1000), file: dmy(get(first, 'fileGenerationDate')),
        },
    };
}

/**
 * The EU's consolidated list of persons, groups and entities subject to financial sanctions (docs/sources.md §
 * eu-sanctions), the full CSV (format 1.1) of the Commission's Financial Sanctions Database, keyless: every current
 * entry, each read. One entry is many rows (a row per name, address, birth date, identity document, citizenship). Key
 * `<logical id>:<FNV-1a of its rows>`: a new or amended entry is a new key. A removal has no key. `at` is the newest
 * publication date of a legal act about the entry.
 */
export default {
    id: 'eu-sanctions',
    describe: 'EU consolidated financial sanctions list (CSV): each new or amended person and entity; keyless',
    classes: ['sanctions.eu.person', 'sanctions.eu.entity'],
    terms: 'eu-sanctions',
    needs: [],
    optional: [],
    minEvery: '6h',
    params: {},
    requests() {
        return [{ url: LIST, headers: { accept: 'text/csv' } }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const text = bodyOf(response);
            let col = null, group = [], current = null;
            const flush = () => { const r = group.length ? record(group, col) : null; if (r) records.push(r); group = []; };
            for (const row of rows(text)) {
                if (!col) {
                    col = Object.fromEntries(row.map((name, i) => [name.trim(), i]));
                    if (col.Entity_LogicalId === undefined) throw new Error('eu-sanctions: the answer is not the sanctions CSV');
                    continue;
                }
                const id = row[col.Entity_LogicalId];
                if (id !== current) { flush(); current = id; }
                group.push(row);
            }
            flush();
        }
        return clocked(records);
    },
};
