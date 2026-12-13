import { blocks, bodyOf, clip, clocked, fnv32, tagText } from './text.js';

const LIST = 'https://scsanctions.un.org/resources/xml/en/consolidated.xml';
const values = (xml, tag) => {
    const block = blocks(xml, tag)[0];
    return block ? blocks(block, 'VALUE').map(v => tagText(v, 'VALUE')).filter(Boolean) : [];
};

/**
 * The identity documents of an INDIVIDUAL, read by the XSD's elements (sc-sanctions.xsd): `INDIVIDUAL_DOCUMENT` holds
 * TYPE_OF_DOCUMENT (and TYPE_OF_DOCUMENT2), NUMBER, ISSUING_COUNTRY, DATE_OF_ISSUE, DATE_OF_EXPIRY, CITY_OF_ISSUE,
 * COUNTRY_OF_ISSUE and NOTE. The schema has no such element for an ENTITY: the list publishes no registration number,
 * tax number, LEI or IMO number for an organisation or a vessel.
 */
const identifications = (entry) => blocks(entry, 'INDIVIDUAL_DOCUMENT').map(d => ({
    type: (tagText(d, 'TYPE_OF_DOCUMENT') ?? '').toLowerCase(), type2: tagText(d, 'TYPE_OF_DOCUMENT2'), number: tagText(d, 'NUMBER'),
    country: tagText(d, 'ISSUING_COUNTRY') ?? tagText(d, 'COUNTRY_OF_ISSUE'), issued: tagText(d, 'DATE_OF_ISSUE'), expires: tagText(d, 'DATE_OF_EXPIRY'),
})).filter(d => d.number);

/**
 * The UN Security Council Consolidated List (docs/sources.md § un-sanctions), XML, keyless: every current individual
 * and entity, each read. Key `<DATAID>:<FNV-1a of the entry's XML, white space collapsed>`: a new entry and an amended
 * one are new keys (the list's VERSIONNUM is 1 on every entry, so it cannot say). A removal has no key. `at` is the
 * entry's newest "last day updated", else the day it was listed.
 */
export default {
    id: 'un-sanctions',
    describe: 'UN Security Council Consolidated List (XML): each new or amended individual and entity; keyless',
    classes: ['sanctions.un.individual', 'sanctions.un.entity'],
    terms: 'un-sanctions',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: {},
    requests() {
        return [{ url: LIST, headers: { accept: 'application/xml' } }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const xml = bodyOf(response);
            if (!xml.includes('<CONSOLIDATED_LIST')) throw new Error('un-sanctions: the answer is not the consolidated list');
            for (const [tag, kind] of [['INDIVIDUAL', 'individual'], ['ENTITY', 'entity']]) {
                for (const entry of blocks(xml, tag)) {
                    const id = tagText(entry, 'DATAID');
                    const listed = tagText(entry, 'LISTED_ON');
                    if (!id || !listed) continue;
                    const updated = values(entry, 'LAST_DAY_UPDATED').sort();
                    const name = ['FIRST_NAME', 'SECOND_NAME', 'THIRD_NAME', 'FOURTH_NAME'].map(t => tagText(entry, t)).filter(Boolean).join(' ');
                    const reference = tagText(entry, 'REFERENCE_NUMBER');
                    const regime = tagText(entry, 'UN_LIST_TYPE');
                    const aliases = blocks(entry, `${tag}_ALIAS`).map(a => tagText(a, 'ALIAS_NAME')).filter(Boolean);
                    records.push({
                        key: `${id}:${fnv32(entry.replace(/\s+/g, ' '))}`,
                        class: `sanctions.un.${kind}`,
                        at: updated.at(-1) ?? listed,
                        title: clip(`UN ${regime} ${reference}: ${name} (${kind}, listed ${listed}${updated.length ? `, updated ${updated.at(-1)}` : ''})`, 300),
                        about: `un-sanctions:${reference ?? id}`,
                        data: {
                            id: Number(id), reference, regime, name, aliases: aliases.slice(0, 20), listed, updated,
                            nationality: values(entry, 'NATIONALITY'), identifications: identifications(entry), comments: clip(tagText(entry, 'COMMENTS1'), 2000),
                        },
                    });
                }
            }
        }
        return clocked(records);
    },
};
